// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Runs one Step of one Post. The Post runner, not the Connector, owns never-post-twice: a Step's
 * outcome is saved in the Post's own storage (the journal) before it is written to D1, and a saved
 * outcome is recorded again instead of calling YouTube again.
 */
import type { BudgetCost, ChannelId, ConnectionId, ConnectorId, JsonObject, PostError, PostId } from "../../shared/domain";
import { toWallTime } from "../../shared/wall-time";
import { describeLimitWindow, findEarliestFit, recordSpending, releasePost, reservePost } from "../budgets/budget-store";
import { findReconnectAt, markConnectionNeedsReconnect, readChannelRecord, saveConnectionTokens } from "../channels/channel-store";
import { readAppCredentials } from "../channels/connector-app-store";
import { isRenewalDue, requestRenewal } from "../channels/token-refresh";
import { KeyMismatchError } from "../config/key-check";
import type { MediaHandle, StepResult } from "../connector";
import { findConnector } from "../connectors/registry";
import type { Env } from "../env";
import { deleteMediaIfDone } from "../media/media-cleanup";
import { createMediaHandles, listMediaRows, toMediaFacts } from "../media/media-store";
import { raiseNotification } from "../notifications/notification-store";
import { addPostEvent, findPostRow, type PostRow } from "../posts/post-store";
import { RETRY_POLICY } from "../scheduler";
import { readSetting } from "../settings";
import { cancelPost, ensurePostArmed } from "./post-alarm";
import { createRunOnce, type GuardedCallStore } from "./run-once";
import { createErrorResult, runStep } from "./run-step";

/** Shortest wait between two Steps. */
const MIN_STEP_GAP_MS = 1000;

/** A Step's outcome as the journal keeps it. */
export interface StepOutcome {
  result: StepResult;
  at: number;
  /** "YouTube · Rye & Co.", for the timeline. */
  target: string;
  /** Saved data couldn't be decrypted: the key-mismatch Notification stands in for the Post's own. */
  isKeyMismatch?: boolean;
  /** The Connection whose login the Step used: the one a refused login marks. */
  connectionId?: ConnectionId;
}

/** When the Post's next Step runs, and whether it starts a new attempt (a retry) from Step 1. */
export interface NextStep {
  afterMs: number;
  isNewAttempt: boolean;
}

/** Where a Post keeps its outcome between YouTube answering and D1 recording it. */
export interface StepJournal {
  load(): Promise<StepOutcome | undefined>;
  save(outcome: StepOutcome): Promise<void>;
  clear(): Promise<void>;
  /** Calls the Connector sent at most once in this attempt (see runOnce). */
  calls: GuardedCallStore;
}

/**
 * Runs the Post's next Step. Returns when the next Step runs, or null when the Post is finished (or
 * gone). Throws only when our own storage fails, before or after the network call; the journal makes
 * the retry safe.
 */
export async function runPostStep(env: Env, postId: PostId, stepNumber: number, journal: StepJournal): Promise<NextStep | null> {
  const post = await findPostRow(env.DB, postId);
  if (!post || post.status === "done" || post.status === "failed") {
    await journal.clear();
    return null;
  }

  let outcome = await journal.load();
  if (!outcome) {
    if (post.status === "pending") {
      const now = Date.now();
      // Quota used up: fail now, saying when it resets, rather than half-upload.
      const overBudget = await findBudgetRefusal(env, post, now);
      if (overBudget) {
        outcome = { result: createErrorResult(overBudget), at: now, target: await describeTarget(env, post) };
      } else {
        // Claim it; no change means it was deleted or changed since it was read.
        const [claimed] = await env.DB.batch([
          env.DB.prepare("UPDATE posts SET status = 'running', attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'pending'").bind(now, post.id),
          // The attempt's post counts against the Budget now; released if the attempt fails.
          reservePost(env.DB, post.connector_id as ConnectorId, post.channel_id as ChannelId, post.id, now),
        ]);
        if (!claimed?.meta.changes) return null;
      }
    }
    outcome ??= await attemptStep(env, post, stepNumber, journal.calls).catch(async (error: unknown): Promise<StepOutcome> => {
      if (!(error instanceof KeyMismatchError)) throw error;
      return { result: createErrorResult(error.message), at: Date.now(), target: await describeTarget(env, post), isKeyMismatch: true };
    });
    await journal.save(outcome);
  }
  const next = await recordOutcome(env, post, outcome);
  await journal.clear();
  return next;
}

/** "YouTube · Rye & Co.". */
async function describeTarget(env: Env, post: PostRow): Promise<string> {
  const label = await env.DB.prepare("SELECT label FROM channels WHERE id = ?").bind(post.channel_id).first<{ label: string }>();
  return `${findConnector(post.connector_id)?.name ?? post.connector_id} · ${label?.label ?? "a disconnected channel"}`;
}

/** Calls the Connector for one Step. Failures to read our own data throw; the Connector's never do. */
async function attemptStep(env: Env, post: PostRow, stepNumber: number, calls: GuardedCallStore): Promise<StepOutcome> {
  const connector = findConnector(post.connector_id);
  let channel = await readChannelRecord(env, post.channel_id as ChannelId);
  const target = `${connector?.name ?? post.connector_id} · ${channel?.label ?? "a disconnected channel"}`;
  const fail = (message: string): StepOutcome => ({ result: createErrorResult(message), at: Date.now(), target });
  if (!connector) return fail(`yt-mcp no longer supports ${post.connector_id}.`);
  if (!channel) return fail("This channel was disconnected.");
  // Renew a login that is about to expire first, through the Connection's object so it happens once. A
  // refused renewal marks that Connection, and the Channel moves on to its next one.
  while (channel.status === "active" && isRenewalDue(connector, channel.tokens, Date.now())) {
    const renewal = await requestRenewal(env, channel.connectionId);
    if (renewal !== "renewed" && renewal !== "needs_reconnect") break;
    channel = (await readChannelRecord(env, channel.id)) ?? channel;
    if (renewal === "renewed") break;
  }
  if (channel.status === "needs_reconnect") {
    return { result: createErrorResult(`${connector.name} needs you to reconnect this channel.`, { needsReconnect: true }), at: Date.now(), target };
  }

  const { description, thumbnailMediaId, ...rest } = JSON.parse(post.fields) as JsonObject;
  const mediaIds = [post.media_id, ...(typeof thumbnailMediaId === "string" ? [thumbnailMediaId] : [])];
  const rows = await listMediaRows(env.DB, mediaIds);
  const video = rows.find((m) => m.id === post.media_id);
  const thumbnail = rows.find((m) => m.id === thumbnailMediaId);
  if (!video || video.deleted_at !== null) return fail("The video was deleted from yt-mcp, so it can't be uploaded. Upload it again and post it anew.");
  if (typeof thumbnailMediaId === "string" && (!thumbnail || thumbnail.deleted_at !== null)) return fail("The thumbnail image was deleted from yt-mcp. Upload it again and post anew.");
  const origin = (await readSetting(env.DB, "instance_url")) ?? "";
  const [media] = await createMediaHandles(env, [video], origin);
  const optionMedia: Record<string, MediaHandle> = thumbnail ? { thumbnailMediaId: (await createMediaHandles(env, [thumbnail], origin))[0]! } : {};
  const options = connector.options.parse({ ...rest, ...(typeof thumbnailMediaId === "string" ? { thumbnailMediaId } : {}) });
  let result = await runStep(
    connector,
    {
      app: await readAppCredentials(env, connector),
      channel,
      fetch: (input, init) => fetch(input, init),
      runOnce: createRunOnce(calls, connector.name),
      saveTokens: async (tokens) => {
        channel.tokens = tokens;
        try {
          await saveConnectionTokens(env, channel.connectionId, tokens, findReconnectAt(connector, tokens));
        } catch (error) {
          // Upload with the new login anyway; the next Step renews again if it must.
          console.error(`Couldn't save renewed tokens for channel ${channel.id}:`, error);
        }
      },
      now: () => Date.now(),
    },
    { text: typeof description === "string" ? description : "", media: [media!], optionMedia, options, state: JSON.parse(post.state) as JsonObject, stepNumber },
  );
  if (result.kind === "wait" && stepNumber >= RETRY_POLICY.maxStepsPerAttempt) {
    result = createErrorResult(`${connector.name} kept processing for too long. Try again later.`);
  }
  return { result, at: Date.now(), target, connectionId: channel.connectionId };
}

/** Writes an outcome to D1. Safe to repeat with the same outcome. */
async function recordOutcome(env: Env, post: PostRow, { result, at, target, isKeyMismatch, connectionId }: StepOutcome): Promise<NextStep | null> {
  const db = env.DB;
  const postId = post.id as PostId;
  const spending = recordSpending(db, post.connector_id as ConnectorId, post.channel_id as ChannelId, postId, result.spent, at);
  // A refusal before the claim (quota) finds the Post still pending.
  const isActive = "status IN ('pending', 'running')";
  switch (result.kind) {
    case "done":
      await db.batch([
        db
          .prepare(`UPDATE posts SET status = 'done', video_id = ?, url = ?, error = NULL, retry_block = NULL, state = '{}', published_at = ?, updated_at = ? WHERE id = ? AND ${isActive}`)
          .bind(result.platformPostId, result.url, at, at, postId),
        addPostEvent(db, { postId, type: "done", message: `Uploaded to ${target}`, at }),
        ...spending,
      ]);
      await deleteMediaIfDone(env, postId, at);
      return null;
    case "wait":
      await db.batch([
        db.prepare(`UPDATE posts SET state = ?, run_at = ?, updated_at = ? WHERE id = ? AND ${isActive}`).bind(JSON.stringify(result.state), at + result.afterMs, at, postId),
        ...spending,
      ]);
      return { afterMs: Math.max(MIN_STEP_GAP_MS, result.afterMs), isNewAttempt: false };
    case "error": {
      const error: PostError = { message: result.message, isRetryable: result.isRetryable, needsReconnect: result.needsReconnect, retryAfterMs: result.retryAfterMs };
      const isManual = post.is_manual_attempt === 1;
      const retriesUsed = post.auto_retry_count;
      const policyDelayMs = RETRY_POLICY.autoRetryDelaysMs[retriesUsed];
      if (result.isRetryable && !result.needsReconnect && !isManual && policyDelayMs !== undefined) {
        // Longer if YouTube asked for it.
        const delayMs = Math.max(policyDelayMs, result.retryAfterMs ?? 0);
        // The retry resumes from the last saved state (an upload continues where it stopped): the Connector
        // confirms what that state says before acting on it, as after a crash.
        await db.batch([
          db
            .prepare(`UPDATE posts SET status = 'pending', error = ?, auto_retry_count = auto_retry_count + 1, run_at = ?, updated_at = ? WHERE id = ? AND ${isActive}`)
            .bind(JSON.stringify(error), at + delayMs, at, postId),
          addPostEvent(db, { postId, type: "retry", message: `${target} failed; retrying in ${describeWait(delayMs)}: ${result.message}`, at }),
          releasePost(db, postId),
          ...spending,
        ]);
        return { afterMs: delayMs, isNewAttempt: true };
      }
      if (result.needsReconnect && connectionId && (await hasOtherWorkingConnection(db, post.channel_id as ChannelId, connectionId))) {
        // That sign-in is dead but another reaches the Channel: mark it and go again at once with the next one.
        await db.batch([
          markConnectionNeedsReconnect(db, connectionId),
          db.prepare(`UPDATE posts SET status = 'pending', error = ?, run_at = ?, updated_at = ? WHERE id = ? AND ${isActive}`).bind(JSON.stringify(error), at, at, postId),
          addPostEvent(db, { postId, type: "retry", message: `${target}: a sign-in was refused; retrying with another one`, at }),
          releasePost(db, postId),
          ...spending,
        ]);
        return { afterMs: 0, isNewAttempt: true };
      }
      const failedMessage = retriesUsed > 0 ? `${target} failed after ${retriesUsed} automatic ${retriesUsed === 1 ? "retry" : "retries"}: ${result.message}` : `${target} failed: ${result.message}`;
      await db.batch([
        ...(result.needsReconnect && connectionId ? [markConnectionNeedsReconnect(db, connectionId)] : []),
        db
          .prepare(`UPDATE posts SET status = 'failed', error = ?, retry_block = ?, state = '{}', updated_at = ? WHERE id = ? AND ${isActive}`)
          .bind(JSON.stringify(error), result.needsReconnect ? "needs_reconnect" : null, at, postId),
        addPostEvent(db, { postId, type: "failed", message: failedMessage, at }),
        releasePost(db, postId),
        ...spending,
        // The user pressed Retry and is watching: no notification for its failure.
        ...(isManual || isKeyMismatch
          ? []
          : [
              raiseNotification(db, {
                kind: "post_failed",
                message: failedMessage,
                suggestion: result.needsReconnect ? "Reconnect the channel, then press Try again on the post." : "Check the post, then press Try again.",
                postId,
                channelId: post.channel_id as ChannelId,
                at,
              }),
            ]),
      ]);
      return null;
    }
  }
}

/** Gives up on a Post that couldn't run at all, so it doesn't wait forever. */
export async function abandonPost(env: Env, postId: PostId, message: string): Promise<void> {
  const now = Date.now();
  const error: PostError = { message, isRetryable: true, needsReconnect: false, retryAfterMs: null };
  const row = await env.DB.prepare("UPDATE posts SET status = 'failed', error = ?, state = '{}', updated_at = ? WHERE id = ? AND status IN ('pending', 'running') RETURNING channel_id")
    .bind(JSON.stringify(error), now, postId)
    .first<{ channel_id: string }>();
  if (!row) return;
  await env.DB.batch([
    addPostEvent(env.DB, { postId, type: "failed", message, at: now }),
    raiseNotification(env.DB, { kind: "post_failed", message, suggestion: "Press Try again on the post.", postId, channelId: row.channel_id as ChannelId, at: now }),
  ]);
}

/**
 * Why the Post can't start now because its Budget (YouTube's daily quota, per Connector App) is used
 * up, saying when it resets; null when it fits.
 */
async function findBudgetRefusal(env: Env, post: PostRow, now: number): Promise<string | null> {
  const connector = findConnector(post.connector_id);
  if (!connector || connector.rateLimits.length === 0) return null;
  const fit = await findEarliestFit(env.DB, connector, post.channel_id as ChannelId, await estimateCost(env, post), now);
  if (fit.earliestAt <= now) return null;
  const timeZone = (await readSetting(env.DB, "timezone")) ?? "UTC";
  const [day, time] = toWallTime(fit.earliestAt, timeZone).split("T");
  const when = day === toWallTime(now, timeZone).split("T")[0] ? `${time} ${timeZone}` : `${day} ${time} ${timeZone}`;
  const limitName = fit.blockingLimit ? `${connector.name}'s ${describeLimitWindow(fit.blockingLimit)} limit` : `${connector.name}'s limit`;
  return `${limitName} for your Google Cloud project is used up, so nothing was uploaded. It resets at ${when}; press Try again after that.`;
}

/** What the Post will use: the Connector's estimate (YouTube's quota units), or one post. */
async function estimateCost(env: Env, post: PostRow): Promise<BudgetCost> {
  const connector = findConnector(post.connector_id);
  if (!connector?.estimateCost) return { post: 1 };
  const media = (await listMediaRows(env.DB, [post.media_id])).map(toMediaFacts);
  const { description, ...options } = JSON.parse(post.fields) as JsonObject;
  return connector.estimateCost({ text: typeof description === "string" ? description : "", media, options: connector.options.parse(options) });
}

/** "1 min", "20 min", "2 h". */
function describeWait(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 120 ? `${Math.max(1, minutes)} min` : `${Math.round(minutes / 60)} h`;
}

/** Whether a Connection other than this one still reaches the Channel and works. */
async function hasOtherWorkingConnection(db: D1Database, channelId: ChannelId, connectionId: ConnectionId): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM connection_channels cc JOIN connections co ON co.id = cc.connection_id WHERE cc.channel_id = ? AND co.id != ? AND co.status = 'active' LIMIT 1")
    .bind(channelId, connectionId)
    .first();
  return row !== null;
}

/** Fails every unfinished Post to a Channel and stops their alarms, e.g. when it is disconnected. */
export async function stopChannelPosts(env: Env, channelId: ChannelId, message: string): Promise<void> {
  const now = Date.now();
  const error: PostError = { message, isRetryable: false, needsReconnect: true, retryAfterMs: null };
  const { results } = await env.DB.prepare(
    `UPDATE posts SET status = 'failed', error = ?, retry_block = 'needs_reconnect', state = '{}', updated_at = ?
     WHERE channel_id = ? AND status IN ('pending', 'running') RETURNING id`,
  )
    .bind(JSON.stringify(error), now, channelId)
    .all<{ id: string }>();
  if (results.length === 0) return;
  await env.DB.batch(results.map((r) => addPostEvent(env.DB, { postId: r.id as PostId, type: "failed", message, at: now })));
  await Promise.all(results.map((r) => cancelPost(env, r.id as PostId).catch((e: unknown) => console.error(`Couldn't cancel post ${r.id}:`, e))));
}

/** Posts this long overdue have lost their alarm (a healthy one runs within seconds). */
const LOST_ALARM_GRACE_MS = 10 * 60_000;
/** Posts checked per maintenance run. */
const MAX_REARM_COUNT = 40;

/** Re-arms overdue Posts whose alarm went missing. Returns how many were re-armed. */
export async function rearmLostPosts(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id FROM posts WHERE status IN ('pending', 'running') AND run_at <= ? ORDER BY run_at LIMIT ?")
    .bind(now - LOST_ALARM_GRACE_MS, MAX_REARM_COUNT)
    .all<{ id: string }>();
  let count = 0;
  for (const { id } of results) {
    try {
      if (await ensurePostArmed(env, id as PostId)) count++;
    } catch (error) {
      console.error(`Couldn't re-arm post ${id}:`, error);
    }
  }
  return count;
}
