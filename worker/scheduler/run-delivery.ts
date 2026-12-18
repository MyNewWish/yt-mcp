// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Runs one Step of one Delivery. The scheduler, not the Provider, owns never-post-twice: a Step's
 * outcome is saved in the Delivery's own storage (the journal) before it is written to D1, and a saved
 * outcome is recorded again instead of calling the network again.
 */
import type { AccountId, BudgetCost, DeliveryError, DeliveryId, JsonObject, PostId, ProviderId } from "../../shared/domain";
import { toWallTime } from "../../shared/wall-time";
import { findReconnectAt, markAccountNeedsReconnect, readAccountRecord, saveAccountTokens } from "../accounts/account-store";
import { readAppCredentials } from "../accounts/provider-app-store";
import { isRenewalDue, requestRenewal } from "../accounts/token-refresh";
import { describeLimitWindow, findEarliestFit, recordSpending, refreshNetworkAllowance, releasePost, reservePost } from "../budgets/budget-store";
import { KeyMismatchError } from "../config/key-check";
import type { Env } from "../env";
import { listOptionMediaKeys, type StepResult } from "../provider";
import { deleteMediaIfPublished } from "../media/media-cleanup";
import { createMediaHandles, listMediaRows, toMediaFacts } from "../media/media-store";
import { findProvider } from "../providers/registry";
import { raiseNotification } from "../notifications/notification-store";
import { readSetting } from "../settings";
import { RETRY_POLICY } from "../scheduler";
import { addPostEvent, findDeliveryRow, findPostRow, refreshPostStatus, type DeliveryRow } from "../posts/post-store";
import { cancelDelivery, ensureDeliveryArmed } from "./delivery-alarm";
import { createRunOnce, type GuardedCallStore } from "./run-once";
import { createErrorResult, runStep } from "./run-step";

/** Shortest wait between two Steps. */
const MIN_STEP_GAP_MS = 1000;

/** A Step's outcome as the journal keeps it. */
export interface StepOutcome {
  result: StepResult;
  at: number;
  /** "Bluesky · Personal", for the timeline. */
  target: string;
  /** Saved data couldn't be decrypted: the key-mismatch Notification stands in for the Delivery's own. */
  isKeyMismatch?: boolean;
}

/** When the Delivery's next Step runs, and whether it starts a new attempt (a retry) from Step 1. */
export interface NextStep {
  afterMs: number;
  isNewAttempt: boolean;
}

/** Where a Delivery keeps its outcome between the network answering and D1 recording it. */
export interface StepJournal {
  load(): Promise<StepOutcome | undefined>;
  save(outcome: StepOutcome): Promise<void>;
  clear(): Promise<void>;
  /** Calls the Provider sent at most once in this attempt (see runOnce). */
  calls: GuardedCallStore;
}

/**
 * Runs the Delivery's next Step. Returns when the next Step runs, or null when the
 * Delivery is finished (or gone). Throws only when our own storage fails, before or after the network
 * call; the journal makes the retry safe.
 */
export async function runDeliveryStep(env: Env, deliveryId: DeliveryId, stepNumber: number, journal: StepJournal): Promise<NextStep | null> {
  const delivery = await findDeliveryRow(env.DB, deliveryId);
  if (!delivery || delivery.status === "published" || delivery.status === "failed") {
    await journal.clear();
    return null;
  }

  let outcome = await journal.load();
  if (!outcome) {
    if (delivery.status === "pending" || delivery.status === "postponed") {
      const now = Date.now();
      // Over its Budget: wait for room rather than call a network that would refuse. Not an attempt.
      const postponed = await postponeIfOverBudget(env, delivery, now);
      if (postponed) return postponed;
      // Claim it; no change means it was deleted or changed since it was read.
      const [claimed] = await env.DB.batch([
        // A Post being edited is locked as a draft: its Deliveries can't start.
        env.DB.prepare(
          `UPDATE deliveries SET status = 'running', attempt_count = attempt_count + 1, postponed_reason = NULL, updated_at = ?
           WHERE id = ? AND status IN ('pending', 'postponed') AND (SELECT status FROM posts WHERE posts.id = deliveries.post_id) IN ('scheduled', 'publishing')`,
        ).bind(now, delivery.id),
        // The attempt's post counts against the Budget now; released if the attempt fails.
        reservePost(env.DB, delivery.provider_id as ProviderId, delivery.account_id as AccountId, delivery.id, now),
        // The first Delivery to start moves a scheduled Post to publishing; say so once.
        env.DB.prepare(
          `INSERT INTO post_events (post_id, delivery_id, type, message, created_at)
           SELECT ?1, NULL, 'publishing', 'Started posting', ?2
           WHERE (SELECT status FROM posts WHERE id = ?1) = 'scheduled'
             AND EXISTS (SELECT 1 FROM deliveries WHERE id = ?3 AND status = 'running')`,
        ).bind(delivery.post_id, now, delivery.id),
        ...refreshPostStatus(env.DB, delivery.post_id as PostId, now),
      ]);
      if (!claimed?.meta.changes) return null;
    }
    outcome = await attemptStep(env, delivery, stepNumber, journal.calls).catch((error: unknown): StepOutcome => {
      if (!(error instanceof KeyMismatchError)) throw error;
      const target = findProvider(delivery.provider_id)?.name ?? delivery.provider_id;
      return { result: createErrorResult(error.message), at: Date.now(), target, isKeyMismatch: true };
    });
    await journal.save(outcome);
  }
  const next = await recordOutcome(env, delivery, outcome);
  await journal.clear();
  return next;
}

/** Calls the Provider for one Step. Failures to read our own data throw; the Provider's never do. */
async function attemptStep(env: Env, delivery: DeliveryRow, stepNumber: number, calls: GuardedCallStore): Promise<StepOutcome> {
  const provider = findProvider(delivery.provider_id);
  const post = await findPostRow(env.DB, delivery.post_id as PostId);
  let account = await readAccountRecord(env, delivery.account_id as AccountId);
  const target = `${provider?.name ?? delivery.provider_id} · ${account?.label ?? "a disconnected account"}`;
  const fail = (message: string): StepOutcome => ({ result: createErrorResult(message), at: Date.now(), target });
  if (!post) return fail("The post was deleted.");
  if (!provider) return fail(`Fanout no longer supports ${delivery.provider_id}.`);
  if (!account) return fail("This account was disconnected.");
  // Renew a login that is about to expire first, through the Account's object so it happens once.
  if (isRenewalDue(provider, account.tokens, Date.now())) {
    const renewal = await requestRenewal(env, account.id);
    if (renewal === "needs_reconnect") {
      return { result: createErrorResult(`${provider.name} needs you to reconnect this account.`, { needsReconnect: true }), at: Date.now(), target };
    }
    if (renewal === "renewed") account = (await readAccountRecord(env, account.id)) ?? account;
  }

  const mediaIds = JSON.parse(post.media_ids) as string[];
  const mediaRows = await listMediaRows(env.DB, mediaIds);
  if (mediaRows.length !== mediaIds.length) return fail("One of the post's files is missing from Fanout. Duplicate the post and attach the files again.");
  if (mediaRows.some((m) => m.deleted_at !== null)) return fail("The post's media was deleted, so it can't be posted again. Duplicate the post and attach the files again.");
  // Networks that fetch media themselves need a public address: the one recorded from signed-in visits.
  const media = await createMediaHandles(env, mediaRows, (await readSetting(env.DB, "instance_url")) ?? "");
  const options = (JSON.parse(post.options_by_provider) as Record<string, JsonObject>)[provider.id] ?? {};
  // Files options point at (YouTube's thumbnail), by option key.
  const optionMediaIds = listOptionMediaKeys(provider).flatMap((key) => (typeof options[key] === "string" ? [[key, options[key]] as const] : []));
  const optionMediaRows = await listMediaRows(env.DB, optionMediaIds.map(([, id]) => id));
  if (optionMediaRows.length !== optionMediaIds.length || optionMediaRows.some((m) => m.deleted_at !== null)) return fail("An image the post's options point at is missing from Fanout. Edit the post and choose it again.");
  const optionHandles = await createMediaHandles(env, optionMediaRows, (await readSetting(env.DB, "instance_url")) ?? "");
  const optionMedia = Object.fromEntries(optionMediaIds.map(([key, id]) => [key, optionHandles.find((h) => h.id === id)!]));
  const text = (JSON.parse(post.text_by_provider) as Record<string, string>)[provider.id]?.trim() || post.text;
  let result = await runStep(
    provider,
    {
      app: await readAppCredentials(env, provider),
      account,
      fetch: (input, init) => fetch(input, init),
      runOnce: createRunOnce(calls, provider.name),
      saveTokens: async (tokens) => {
        account.tokens = tokens;
        try {
          await saveAccountTokens(env, account.id, tokens, findReconnectAt(provider, tokens));
        } catch (error) {
          // Publish with the new login anyway; the next Step renews again if it must.
          console.error(`Couldn't save renewed tokens for account ${account.id}:`, error);
        }
      },
      now: () => Date.now(),
    },
    { text, media, optionMedia, options: provider.options.parse(options), state: JSON.parse(delivery.state) as JsonObject, stepNumber },
  );
  if (result.kind === "wait" && stepNumber >= RETRY_POLICY.maxStepsPerAttempt) {
    result = createErrorResult(`${provider.name} kept processing for too long. Try again later.`);
  }
  return { result, at: Date.now(), target };
}

/** Writes an outcome to D1. Safe to repeat with the same outcome. */
async function recordOutcome(env: Env, delivery: DeliveryRow, { result, at, target, isKeyMismatch }: StepOutcome): Promise<NextStep | null> {
  const db = env.DB;
  const postId = delivery.post_id as PostId;
  const deliveryId = delivery.id as DeliveryId;
  const spending = recordSpending(db, delivery.provider_id as ProviderId, delivery.account_id as AccountId, deliveryId, result.spent, at);
  switch (result.kind) {
    case "done":
      await db.batch([
        db
          .prepare(
            `UPDATE deliveries SET status = 'published', platform_post_id = ?, url = ?, error = NULL, retry_block = NULL, state = '{}', published_at = ?, updated_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .bind(result.platformPostId, result.url, at, at, deliveryId),
        addPostEvent(db, { postId, deliveryId, type: "published", message: `Posted to ${target}`, at }),
        ...spending,
        ...refreshPostStatus(db, postId, at),
      ]);
      await deleteMediaIfPublished(env, postId, at);
      return null;
    case "wait":
      await db.batch([
        db.prepare("UPDATE deliveries SET state = ?, run_at = ?, updated_at = ? WHERE id = ? AND status = 'running'").bind(JSON.stringify(result.state), at + result.afterMs, at, deliveryId),
        ...spending,
      ]);
      return { afterMs: Math.max(MIN_STEP_GAP_MS, result.afterMs), isNewAttempt: false };
    case "error": {
      const error: DeliveryError = { message: result.message, isRetryable: result.isRetryable, needsReconnect: result.needsReconnect, retryAfterMs: result.retryAfterMs };
      const isManual = delivery.is_manual_attempt === 1;
      const retriesUsed = delivery.auto_retry_count;
      const policyDelayMs = RETRY_POLICY.autoRetryDelaysMs[retriesUsed];
      if (result.isRetryable && !result.needsReconnect && !isManual && policyDelayMs !== undefined) {
        // Longer if the network asked for it.
        const delayMs = Math.max(policyDelayMs, result.retryAfterMs ?? 0);
        // The retry resumes from the last saved state (an upload continues where it stopped): Providers
        // confirm what that state says before acting on it, as after a crash.
        await db.batch([
          db
            .prepare(
              `UPDATE deliveries SET status = 'pending', error = ?, auto_retry_count = auto_retry_count + 1, run_at = ?, updated_at = ?
               WHERE id = ? AND status = 'running'`,
            )
            .bind(JSON.stringify(error), at + delayMs, at, deliveryId),
          addPostEvent(db, { postId, deliveryId, type: "retry", message: `${target} failed; retrying in ${describeWait(delayMs)}: ${result.message}`, at }),
          releasePost(db, deliveryId),
          ...spending,
          ...refreshPostStatus(db, postId, at),
        ]);
        return { afterMs: delayMs, isNewAttempt: true };
      }
      const failedMessage = retriesUsed > 0 ? `${target} failed after ${retriesUsed} automatic ${retriesUsed === 1 ? "retry" : "retries"}: ${result.message}` : `${target} failed: ${result.message}`;
      await db.batch([
        db
          .prepare(
            `UPDATE deliveries SET status = 'failed', error = ?, retry_block = ?, state = '{}', updated_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .bind(JSON.stringify(error), result.needsReconnect ? "needs_reconnect" : null, at, deliveryId),
        ...(result.needsReconnect ? [markAccountNeedsReconnect(db, delivery.account_id as AccountId)] : []),
        addPostEvent(db, { postId, deliveryId, type: "failed", message: failedMessage, at }),
        releasePost(db, deliveryId),
        ...spending,
        // The user pressed Retry and is watching: no notification for its failure.
        ...(isManual || isKeyMismatch
          ? []
          : [
              raiseNotification(db, {
                kind: "delivery_failed",
                message: failedMessage,
                suggestion: result.needsReconnect ? "Reconnect the account, then press Try again on the post." : "Check the post, then press Try again.",
                postId,
                deliveryId,
                accountId: delivery.account_id as AccountId,
                at,
              }),
            ]),
        ...refreshPostStatus(db, postId, at),
      ]);
      return null;
    }
  }
}

/** Gives up on a Delivery that couldn't run at all, so its Post doesn't wait forever. */
export async function abandonDelivery(env: Env, deliveryId: DeliveryId, message: string): Promise<void> {
  const now = Date.now();
  const error: DeliveryError = { message, isRetryable: true, needsReconnect: false, retryAfterMs: null };
  const row = await env.DB.prepare(
    "UPDATE deliveries SET status = 'failed', error = ?, state = '{}', updated_at = ? WHERE id = ? AND status IN ('pending', 'running') RETURNING post_id",
  )
    .bind(JSON.stringify(error), now, deliveryId)
    .first<{ post_id: string }>();
  if (!row) return;
  const postId = row.post_id as PostId;
  await env.DB.batch([
    addPostEvent(env.DB, { postId, deliveryId, type: "failed", message, at: now }),
    raiseNotification(env.DB, { kind: "delivery_failed", message, suggestion: "Press Try again on the post.", postId, deliveryId, accountId: null, at: now }),
    ...refreshPostStatus(env.DB, postId, now),
  ]);
}

/**
 * Postpones a Delivery whose post doesn't fit its Account's Budget now, until the earliest time it
 * does, saying why. Returns when to look again, or null when it fits.
 */
async function postponeIfOverBudget(env: Env, delivery: DeliveryRow, now: number): Promise<NextStep | null> {
  const provider = findProvider(delivery.provider_id);
  if (!provider || (provider.rateLimits.length === 0 && !provider.readAllowance)) return null;
  const accountId = delivery.account_id as AccountId;
  if (provider.readAllowance) {
    // A changed key fails the Delivery when it runs, with that reason.
    const account = await readAccountRecord(env, accountId).catch((error: unknown) => {
      if (error instanceof KeyMismatchError) return null;
      throw error;
    });
    if (account) await refreshNetworkAllowance(env.DB, provider, { app: await readAppCredentials(env, provider), account, fetch: (input, init) => fetch(input, init) }, now);
  }
  const fit = await findEarliestFit(env.DB, provider, accountId, await estimateCost(env, delivery), now);
  if (fit.earliestAt <= now) return null;

  const timeZone = (await readSetting(env.DB, "timezone")) ?? "UTC";
  const [day, time] = toWallTime(fit.earliestAt, timeZone).split("T");
  const when = day === toWallTime(now, timeZone).split("T")[0] ? `${time} ${timeZone}` : `${day} ${time} ${timeZone}`;
  const limitName = fit.blockingLimit ? `${provider.name}'s ${describeLimitWindow(fit.blockingLimit)} limit` : `${provider.name}'s limit`;
  const reason = `${limitName} is used up; it posts at ${when}.`;
  const postId = delivery.post_id as PostId;
  const isNewWait = delivery.status !== "postponed" || delivery.run_at !== fit.earliestAt;
  await env.DB.batch([
    env.DB.prepare("UPDATE deliveries SET status = 'postponed', postponed_reason = ?, run_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'postponed')").bind(
      reason,
      fit.earliestAt,
      now,
      delivery.id,
    ),
    ...(isNewWait ? [addPostEvent(env.DB, { postId, deliveryId: delivery.id as DeliveryId, type: "postponed", message: reason, at: now })] : []),
    ...refreshPostStatus(env.DB, postId, now),
  ]);
  return { afterMs: fit.earliestAt - now, isNewAttempt: true };
}

/** What the Delivery's post will use: the Provider's estimate (YouTube's quota units), or one post. */
async function estimateCost(env: Env, delivery: DeliveryRow): Promise<BudgetCost> {
  const provider = findProvider(delivery.provider_id);
  const post = provider?.estimateCost ? await findPostRow(env.DB, delivery.post_id as PostId) : null;
  if (!provider?.estimateCost || !post) return { post: 1 };
  const media = (await listMediaRows(env.DB, JSON.parse(post.media_ids) as string[])).map(toMediaFacts);
  const options = (JSON.parse(post.options_by_provider) as Record<string, JsonObject>)[provider.id] ?? {};
  const text = (JSON.parse(post.text_by_provider) as Record<string, string>)[provider.id]?.trim() || post.text;
  return provider.estimateCost({ text, media, options: provider.options.parse(options) });
}

/** "1 min", "20 min", "2 h". */
function describeWait(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 120 ? `${Math.max(1, minutes)} min` : `${Math.round(minutes / 60)} h`;
}

/** Fails every unfinished Delivery to an Account and stops their alarms, e.g. when it is disconnected. */
export async function stopAccountDeliveries(env: Env, accountId: AccountId, message: string): Promise<void> {
  const now = Date.now();
  const error: DeliveryError = { message, isRetryable: false, needsReconnect: true, retryAfterMs: null };
  const { results } = await env.DB.prepare(
    `UPDATE deliveries SET status = 'failed', error = ?, retry_block = 'needs_reconnect', state = '{}', updated_at = ?
     WHERE account_id = ? AND status IN ('pending', 'running', 'postponed') RETURNING id, post_id`,
  )
    .bind(JSON.stringify(error), now, accountId)
    .all<{ id: string; post_id: string }>();
  if (results.length === 0) return;
  const postIds = [...new Set(results.map((r) => r.post_id as PostId))];
  await env.DB.batch([
    ...results.map((r) => addPostEvent(env.DB, { postId: r.post_id as PostId, deliveryId: r.id as DeliveryId, type: "failed", message, at: now })),
    ...postIds.flatMap((postId) => refreshPostStatus(env.DB, postId, now)),
  ]);
  await Promise.all(results.map((r) => cancelDelivery(env, r.id as DeliveryId).catch((e: unknown) => console.error(`Couldn't cancel delivery ${r.id}:`, e))));
}

/** Deliveries this long overdue have lost their alarm (a healthy one runs within seconds). */
const LOST_ALARM_GRACE_MS = 10 * 60_000;
/** Deliveries checked per cron run; each check is one subrequest (Free plan: 50 per run). */
const MAX_REARM_COUNT = 40;

/** Re-arms overdue Deliveries whose alarm went missing. Returns how many were re-armed. */
export async function rearmLostDeliveries(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT deliveries.id FROM deliveries JOIN posts ON posts.id = deliveries.post_id
     WHERE deliveries.status IN ('pending', 'running') AND posts.status IN ('scheduled', 'publishing') AND deliveries.run_at <= ?
     ORDER BY deliveries.run_at LIMIT ?`,
  )
    .bind(now - LOST_ALARM_GRACE_MS, MAX_REARM_COUNT)
    .all<{ id: string }>();
  let count = 0;
  for (const { id } of results) {
    try {
      if (await ensureDeliveryArmed(env, id as DeliveryId)) count++;
    } catch (error) {
      console.error(`Couldn't re-arm delivery ${id}:`, error);
    }
  }
  return count;
}
