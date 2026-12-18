// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Small helpers every Connector uses to read network answers. */
import type { JsonObject, Millis } from "../../shared/domain";
import type { Fetch } from "../connector";

/** How long the network asks us to wait, from Retry-After (seconds or a date) or RateLimit-Reset (epoch seconds). */
export function readRetryAfterMs(response: Response, now: Millis = Date.now()): Millis | null {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = Number(response.headers.get("ratelimit-reset") ?? response.headers.get("x-rate-limit-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now);
  return null;
}

/** A network answer with its JSON body ({} when the body isn't JSON). */
export interface JsonAnswer {
  response: Response;
  data: JsonObject;
}

/** Calls the network and reads the JSON body, never throwing on a bad body. */
export async function fetchJson(fetch: Fetch, url: string, init: RequestInit = {}): Promise<JsonAnswer> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as JsonObject;
  return { response, data };
}

/** A string field of a JSON object, or null. */
export function readString(data: JsonObject, key: string): string | null {
  const value = data[key];
  return typeof value === "string" ? value : null;
}
