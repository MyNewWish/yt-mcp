// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Google's OAuth client, wired so every call it and `@googleapis/youtube` make goes through a given fetch. */
import { OAuth2Client } from "google-auth-library";
import type { JsonObject } from "../../../shared/domain";
import type { Fetch } from "../../connector";

/** What a Google OAuth client needs: the Connector App's client and the fetch to send through. */
export interface GoogleClientContext {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  fetch: Fetch;
}

/**
 * An OAuth2Client whose calls go through `fetch` and are never retried. Pass it as `auth` to
 * `youtube({ version: "v3", auth })` and the YouTube calls use the same fetch and login.
 */
export function createGoogleClient(input: GoogleClientContext): OAuth2Client {
  return new OAuth2Client({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    redirectUri: input.redirectUri,
    // Retries are the caller's choice (and an upload must never repeat by itself).
    transporterOptions: { fetchImplementation: (url, init) => input.fetch(url, init), retryConfig: { retry: 0 } },
  });
}

/** Google's answer carried by an error the libraries threw, with its JSON body ({} when it isn't JSON); null when Google wasn't reached. */
export function readGoogleAnswer(error: unknown): { response: Response; data: JsonObject } | null {
  const response = (error as { response?: unknown } | null)?.response;
  if (!(response instanceof Response)) return null;
  const data = (response as Response & { data?: unknown }).data;
  return { response, data: data !== null && typeof data === "object" ? (data as JsonObject) : {} };
}
