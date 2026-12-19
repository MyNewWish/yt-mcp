// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Numbers the scheduler is held to. Nothing is retried by itself: Try again is the only retry, and
 * that is a rule, not a setting, so it isn't here.
 */
import type { Millis } from "../shared/domain";

/** Warn this long before a login that can't refresh itself expires. */
export const EXPIRY_WARNING_MS = 7 * 86_400_000;

/** Media never posted is deleted this long after it was uploaded: the upload link's hour plus a day's grace. */
export const UNPOSTED_MEDIA_RETENTION_MS = 25 * 3_600_000;
