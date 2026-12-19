// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Uploads one Post from the queue: checks its Budget, claims it, calls the Connector once and records
 * the outcome. Nothing is retried by itself; Try again queues the Post anew.
 */
import type { BudgetCost, ChannelId, ChannelRecord, ConnectionId, ConnectorId, ErrorTraits, JsonObject, Millis, PostError, PostId } from "../../shared/domain";
import { toWallTime } from "../../shared/wall-time";
import { describeLimitWindow, findEarliestFit, recordSpending, releasePost, reservePost } from "../budgets/budget-store";
import { findReconnectAt, markConnectionNeedsReconnect, readChannelRecord, saveConnectionTokens } from "../channels/channel-store";
import { readAppCredentials } from "../channels/connector-app-store";
import { isRenewalDue, requestRenewal } from "../channels/token-refresh";
import { KeyMismatchError } from "../config/key-check";
import { ConnectorError, type AnyConnector, type MediaHandle, type Published } from "../connector";
import { findConnector } from "../connectors/registry";
import type { Env } from "../env";
import { deleteMediaIfDone } from "../media/media-cleanup";
import { createMediaHandles, listMediaRows, toMediaFacts } from "../media/media-store";
import { raiseNotification } from "../notifications/notification-store";
import { addPostEvent, findPostRow, type PostRow } from "../posts/post-store";
import { readSetting } from "../settings";
import type { SqliteDatabase } from "../storage/sqlite-database";

/** What one upload came to; a done one carries a note when something was left undone (the thumbnail wasn't set). */
type Result = ({ kind: "done"; note: string | null } & Published) | ({ kind: "error"; message: string } & ErrorTraits);

/** An upload's outcome, ready to record. */
interface Outcome {
  result: Result;
  at: Millis;
  /** "YouTube · Rye & Co.", for the timeline. */
  target: string;
  /** Saved data couldn't be decrypted: the key-mismatch Notification stands in for the Post's own. */
  isKeyMismatch?: boolean;
  /** The Connection whose login the upload used: the one a refused login marks. */
  connectionId?: ConnectionId;
}

/** A Post waiting or uploading; a refusal before the claim (quota) finds the Post still pending. */
const UNFINISHED_STATUS_SQL = "status IN ('pending', 'running')";

/** Waits before each try at recording an outcome: YouTube already has the video, so it must not be lost. */
const RECORD_DELAYS_MS = [0, 1_000, 10_000, 60_000];

/** Shown on a Post that was waiting or uploading when yt-mcp stopped. */
export const INTERRUPTED_MESSAGE = "Interrupted by a restart. Press Try again.";
/** Noted on a Post whose video was up but whose thumbnail was still waiting when yt-mcp stopped. */
const INTERRUPTED_FINISH_NOTE = "The thumbnail wasn't set: yt-mcp restarted while YouTube processed the video.";

/** An error result: final unless the traits say otherwise. */
function createErrorResult(message: string, traits: Partial<ErrorTraits> = {}): Result {
  return { kind: "error", message, isRetryable: false, needsReconnect: false, retryAfterMs: null, ...traits };
}

/** Uploads a queued Post. Never throws: a failure of our own storage fails the Post when it can. */
export async function runUpload(env: Env, postId: PostId): Promise<void> {
  let outcome: Outcome | null = null;
  let post: PostRow | null = null;
  try {
    post = await findPostRow(env.DB, postId);
    // Deleted, or stopped (disconnected) while it waited.
    if (!post || post.status !== "pending") return;
    const now = Date.now();
    // Quota used up: fail now, saying when it resets, rather than try.
    const overBudget = await findBudgetRefusal(env, post, now);
    if (overBudget) {
      outcome = { result: createErrorResult(overBudget), at: now, target: await describeTarget(env, post) };
    } else {
      const [claimed] = await env.DB.batch([
        env.DB.prepare("UPDATE posts SET status = 'running', attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'pending'").bind(now, post.id),
        // The attempt's post counts against the Budget now; released if it fails.
        reservePost(env.DB, post.connector_id as ConnectorId, post.channel_id as ChannelId, post.id, now),
      ]);
      if (!claimed?.meta.changes) return;
      outcome = await attemptUpload(env, post).catch(async (error: unknown): Promise<Outcome> => {
        if (!(error instanceof KeyMismatchError)) throw error;
        return { result: createErrorResult(error.message), at: Date.now(), target: await describeTarget(env, post!), isKeyMismatch: true };
      });
    }
  } catch (error) {
    console.error(`Post ${postId}: couldn't upload:`, error);
    await failUnfinishedPosts(env, "yt-mcp couldn't read its database to upload this. Press Try again.", postId).catch((e: unknown) => console.error(`Couldn't fail post ${postId}:`, e));
    return;
  }
  if (!post || !outcome) return;
  const { result } = outcome;
  if (result.kind !== "done" || !result.finish) {
    await recordWithRetries(postId, () => recordOutcome(env, post!, outcome!));
    return;
  }
  // The video is up: save its link now, and finish (the thumbnail) without holding an upload place.
  const { finish } = result;
  const uploaded = post;
  if (!(await recordWithRetries(postId, () => recordVideoLink(env, uploaded, result, outcome!.at)))) return;
  env.UPLOADS.follow(async () => {
    const finished = await finish().catch((error: unknown) => ({ spent: {}, note: `Finishing the upload failed: ${error instanceof Error ? error.message : String(error)}` }));
    await recordWithRetries(postId, () => recordOutcome(env, uploaded, { ...outcome!, result: { ...result, finish: null, spent: finished.spent, note: finished.note }, at: Date.now() }));
  });
}

/** Writes to the database, retrying: YouTube already has the video, so it must not be lost. True when written. */
async function recordWithRetries(postId: PostId, write: () => Promise<void>): Promise<boolean> {
  for (const [index, delayMs] of RECORD_DELAYS_MS.entries()) {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      await write();
      return true;
    } catch (error) {
      console.error(`Post ${postId}: couldn't record the upload (${index + 1}/${RECORD_DELAYS_MS.length}):`, error);
    }
  }
  return false;
}

/** Saves the link of a video that is up while its Post still finishes, with what the upload spent. Safe to repeat. */
async function recordVideoLink(env: Env, post: PostRow, published: Published, at: Millis): Promise<void> {
  const db = env.DB;
  await db.batch([
    db.prepare("UPDATE posts SET video_id = ?, url = ?, published_at = ?, updated_at = ? WHERE id = ? AND status = 'running'").bind(published.platformPostId, published.url, at, at, post.id),
    ...recordSpending(db, post.connector_id as ConnectorId, post.channel_id as ChannelId, post.id, published.spent, at),
  ]);
}

/** "YouTube · Rye & Co.": the Post's Connector and its Channel's label, when the Channel is still there. */
function formatTarget(post: PostRow, channelLabel: string | undefined): string {
  return `${findConnector(post.connector_id)?.name ?? post.connector_id} · ${channelLabel ?? "a disconnected channel"}`;
}

/** The Post's target, reading its Channel's label. */
async function describeTarget(env: Env, post: PostRow): Promise<string> {
  const channel = await env.DB.prepare("SELECT label FROM channels WHERE id = ?").bind(post.channel_id).first<{ label: string }>();
  return formatTarget(post, channel?.label);
}

/** A Post's saved fields: the description as the post's text (empty when unset), the rest as options. */
function readPostFields(post: PostRow): { text: string; options: JsonObject } {
  const { description, ...options } = JSON.parse(post.fields) as JsonObject;
  return { text: typeof description === "string" ? description : "", options };
}

/** Calls the Connector once. Failures to read our own data throw; the Connector's never do. */
async function attemptUpload(env: Env, post: PostRow): Promise<Outcome> {
  const connector = findConnector(post.connector_id);
  let channel = await readChannelRecord(env, post.channel_id as ChannelId);
  const target = formatTarget(post, channel?.label);
  const fail = (message: string): Outcome => ({ result: createErrorResult(message), at: Date.now(), target });
  if (!connector) return fail(`yt-mcp no longer supports ${post.connector_id}.`);
  if (!channel) return fail("This channel was disconnected.");
  channel = await renewIfDue(env, connector, channel);
  if (channel.status === "needs_reconnect") {
    return { result: createErrorResult(`${connector.name} needs you to reconnect this channel.`, { needsReconnect: true }), at: Date.now(), target };
  }

  const { text, options: fields } = readPostFields(post);
  const { thumbnailMediaId, ...rest } = fields;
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
  let current = channel;
  const ctx = {
    app: await readAppCredentials(env, connector),
    channel,
    fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init),
    readAccessToken: async () => {
      // Read again only when due: another renewal may have saved new tokens meanwhile.
      if (isRenewalDue(connector, current.tokens, Date.now())) current = await renewIfDue(env, connector, (await readChannelRecord(env, current.id)) ?? current);
      return current.tokens.accessToken;
    },
  };
  let result: Result;
  try {
    result = { kind: "done", note: null, ...(await connector.publish(ctx, { text, media: [media!], optionMedia, options })) };
  } catch (error) {
    // A ConnectorError keeps its traits; anything else is a network failure.
    result =
      error instanceof ConnectorError
        ? createErrorResult(error.message, { isRetryable: error.isRetryable, needsReconnect: error.needsReconnect, retryAfterMs: error.retryAfterMs })
        : createErrorResult(`${connector.name} failed: ${error instanceof Error ? error.message : String(error)}`, { isRetryable: true });
  }
  return { result, at: Date.now(), target, connectionId: channel.connectionId };
}

/**
 * The Channel with its login renewed first when it's about to expire; renewals of one Connection happen
 * once. A refused renewal marks that Connection, and the Channel moves on to its next one.
 */
async function renewIfDue(env: Env, connector: AnyConnector, channel: ChannelRecord): Promise<ChannelRecord> {
  while (channel.status === "active" && isRenewalDue(connector, channel.tokens, Date.now())) {
    const renewal = await requestRenewal(env, channel.connectionId);
    if (renewal !== "renewed" && renewal !== "needs_reconnect") break;
    channel = (await readChannelRecord(env, channel.id)) ?? channel;
    if (renewal === "renewed") break;
  }
  return channel;
}

/** Writes an outcome to the database. Safe to repeat with the same outcome. */
async function recordOutcome(env: Env, post: PostRow, { result, at, target, isKeyMismatch, connectionId }: Outcome): Promise<void> {
  const db = env.DB;
  const postId = post.id as PostId;
  switch (result.kind) {
    case "done":
      await db.batch([
        db
          .prepare(`UPDATE posts SET status = 'done', video_id = ?, url = ?, error = NULL, retry_block = NULL, published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ? AND ${UNFINISHED_STATUS_SQL}`)
          .bind(result.platformPostId, result.url, at, at, postId),
        addPostEvent(db, { postId, type: "done", message: `Uploaded to ${target}${result.note ? `. ${result.note}` : ""}`, at }),
        ...recordSpending(db, post.connector_id as ConnectorId, post.channel_id as ChannelId, postId, result.spent, at),
      ]);
      await deleteMediaIfDone(env, postId, at);
      return;
    case "error": {
      const error: PostError = { message: result.message, isRetryable: result.isRetryable, needsReconnect: result.needsReconnect, retryAfterMs: result.retryAfterMs };
      const isManual = post.is_manual_attempt === 1;
      if (result.needsReconnect && connectionId && (await hasOtherWorkingConnection(db, post.channel_id as ChannelId, connectionId))) {
        // That sign-in is dead but another reaches the Channel: mark it and go again at once with the next one.
        await db.batch([
          markConnectionNeedsReconnect(db, connectionId),
          db.prepare(`UPDATE posts SET status = 'pending', error = ?, updated_at = ? WHERE id = ? AND ${UNFINISHED_STATUS_SQL}`).bind(JSON.stringify(error), at, postId),
          addPostEvent(db, { postId, type: "other_sign_in", message: `${target}: a sign-in was refused; trying another sign-in for this channel`, at }),
          releasePost(db, postId),
        ]);
        // Nothing was uploaded with the refused login, so this isn't a retry of the upload.
        env.UPLOADS.add(postId);
        return;
      }
      const failedMessage = `${target} failed: ${result.message}`;
      await db.batch([
        ...(result.needsReconnect && connectionId ? [markConnectionNeedsReconnect(db, connectionId)] : []),
        db
          .prepare(`UPDATE posts SET status = 'failed', error = ?, retry_block = ?, updated_at = ? WHERE id = ? AND ${UNFINISHED_STATUS_SQL}`)
          .bind(JSON.stringify(error), result.needsReconnect ? "needs_reconnect" : null, at, postId),
        addPostEvent(db, { postId, type: "failed", message: failedMessage, at }),
        releasePost(db, postId),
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
    }
  }
}

/** Fails every unfinished Post, or only `onlyPostId`, when it can't run, so none waits forever. */
async function failUnfinishedPosts(env: Env, message: string, onlyPostId?: PostId): Promise<void> {
  const now = Date.now();
  const error: PostError = { message, isRetryable: true, needsReconnect: false, retryAfterMs: null };
  const { results } = await env.DB.prepare(
    `UPDATE posts SET status = 'failed', error = ?, updated_at = ? WHERE (?3 IS NULL OR id = ?3) AND ${UNFINISHED_STATUS_SQL} RETURNING id, channel_id`,
  )
    .bind(JSON.stringify(error), now, onlyPostId ?? null)
    .all<{ id: PostId; channel_id: ChannelId }>();
  if (results.length === 0) return;
  await env.DB.batch(
    results.flatMap((row) => [
      releasePost(env.DB, row.id),
      addPostEvent(env.DB, { postId: row.id, type: "failed", message, at: now }),
      raiseNotification(env.DB, { kind: "post_failed", message, suggestion: "Press Try again on the post.", postId: row.id, channelId: row.channel_id, at: now }),
    ]),
  );
}

/**
 * At start: the queue is empty, so every Post still waiting or uploading was cut off by the restart.
 * One whose video was already up is done, with a note that its thumbnail wasn't set.
 */
export async function failInterruptedPosts(env: Env): Promise<void> {
  const now = Date.now();
  const { results: finished } = await env.DB.prepare(
    "UPDATE posts SET status = 'done', error = NULL, retry_block = NULL, updated_at = ? WHERE status = 'running' AND video_id IS NOT NULL RETURNING *",
  )
    .bind(now)
    .all<PostRow>();
  for (const post of finished) {
    await addPostEvent(env.DB, { postId: post.id as PostId, type: "done", message: `Uploaded to ${await describeTarget(env, post)}. ${INTERRUPTED_FINISH_NOTE}`, at: now }).run();
    await deleteMediaIfDone(env, post.id as PostId, now);
  }
  await failUnfinishedPosts(env, INTERRUPTED_MESSAGE);
}

/**
 * Why the Post can't start now because its Budget (YouTube's daily quota, per Connector App) is used
 * up, saying when it resets; null when it fits.
 */
async function findBudgetRefusal(env: Env, post: PostRow, now: Millis): Promise<string | null> {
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
  const { text, options } = readPostFields(post);
  return connector.estimateCost({ text, media, options: connector.options.parse(options) });
}

/** Whether a Connection other than this one still reaches the Channel and works. */
async function hasOtherWorkingConnection(db: SqliteDatabase, channelId: ChannelId, connectionId: ConnectionId): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM connection_channels cc JOIN connections co ON co.id = cc.connection_id WHERE cc.channel_id = ? AND co.id != ? AND co.status = 'active' LIMIT 1")
    .bind(channelId, connectionId)
    .first();
  return row !== null;
}

/** Fails every unfinished Post to a Channel, e.g. when it is disconnected; the queue then skips them. */
export async function stopChannelPosts(env: Env, channelId: ChannelId, message: string): Promise<void> {
  const now = Date.now();
  const error: PostError = { message, isRetryable: false, needsReconnect: true, retryAfterMs: null };
  const { results } = await env.DB.prepare(
    `UPDATE posts SET status = 'failed', error = ?, retry_block = 'needs_reconnect', updated_at = ?
     WHERE channel_id = ? AND ${UNFINISHED_STATUS_SQL} AND video_id IS NULL RETURNING id`,
  )
    .bind(JSON.stringify(error), now, channelId)
    .all<{ id: string }>();
  if (results.length === 0) return;
  await env.DB.batch(results.map((r) => addPostEvent(env.DB, { postId: r.id as PostId, type: "failed", message, at: now })));
}
