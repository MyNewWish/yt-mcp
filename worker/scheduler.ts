// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Numbers the scheduler is held to (spec: "Scheduling, retries and budgets"). A manual Retry is always
 * exactly one attempt with no automatic retries after it; that is a rule, not a setting, so it isn't here.
 */
import type { Millis } from "../shared/domain";

/** How the scheduler retries. */
export interface RetryPolicy {
  /** Waits before each automatic retry after the first attempt; its length is the number of retries. */
  autoRetryDelaysMs: readonly Millis[];
  /** Steps one attempt may take (chunked uploads, processing checks) before it fails. */
  maxStepsPerAttempt: number;
  /** Backoff when our own storage is unavailable; these don't count as attempts. */
  infraRetry: { baseMs: Millis; maxMs: Millis; maxFailureCount: number };
}

/** The agreed policy: three automatic retries after 1, 5 and 20 minutes. */
export const RETRY_POLICY = {
  autoRetryDelaysMs: [60_000, 300_000, 1_200_000],
  maxStepsPerAttempt: 240,
  infraRetry: { baseMs: 30_000, maxMs: 1_800_000, maxFailureCount: 16 },
} as const satisfies RetryPolicy;

/** Failures raised within this window are sent as one email. */
export const NOTIFY_BATCH_MS = 10 * 60_000;
/** Warn this long before a login that can't refresh itself expires. */
export const EXPIRY_WARNING_MS = 7 * 86_400_000;
/** How long media is kept when a Post didn't fully publish, and when an upload was never attached. */
export const MEDIA_RETENTION_MS = { failedPost: 30 * 86_400_000, unattached: 86_400_000 } as const;
