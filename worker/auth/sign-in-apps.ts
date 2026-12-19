// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** How the Worker talks to GitHub and Google to learn who is signing in. */
import type { SignInProviderId } from "../../shared/api";
import { readConnectorApp } from "../channels/connector-app-store";
import type { Env } from "../env";
import { readGitHubClient, type OAuthClient } from "./setup-store";

/** An email GitHub or Google returned, and whether it verified it. */
export interface SignInEmail {
  email: string;
  isVerified: boolean;
}

/** What one sign-in app needs. */
interface SignInAppConfig {
  authorizeUrl: string;
  scope: string;
  /** The saved OAuth client, or null when there is none. */
  readClient(env: Env): Promise<OAuthClient | null>;
  /** Exchanges the code and returns the account's emails. */
  fetchEmails(input: { code: string; codeVerifier: string; redirectUri: string; clientId: string; clientSecret: string }): Promise<SignInEmail[]>;
}

/** Thrown when GitHub or Google answers with something unusable. */
export class SignInAppError extends Error {}

/**
 * OAuth error codes that mean GitHub or Google turned down yt-mcp's sign-in app itself (a wrong id or secret, an
 * unregistered callback URL), so retrying can't help. Sources:
 * https://docs.github.com/en/apps/oauth-apps/maintaining-oauth-apps/troubleshooting-oauth-app-access-token-request-errors,
 * https://docs.github.com/en/apps/oauth-apps/maintaining-oauth-apps/troubleshooting-authorization-request-errors
 * and https://datatracker.ietf.org/doc/html/rfc6749#section-5.2
 */
const APP_REJECTION_CODES = new Set(["incorrect_client_credentials", "redirect_uri_mismatch", "application_suspended", "invalid_client", "unauthorized_client"]);

/** Whether an OAuth error code from GitHub or Google means its sign-in app was turned down. */
export function isAppRejectionCode(code: string): boolean {
  return APP_REJECTION_CODES.has(code);
}

/** Thrown when GitHub or Google answers with an OAuth error code; `code` is its own and holds no secret. */
export class SignInAppCodeError extends SignInAppError {
  constructor(
    endpointName: string,
    readonly code: string,
  ) {
    super(`${endpointName} answered ${code}`);
  }
}

/** Calls GitHub or Google; a network failure becomes a SignInAppError. */
async function send(endpointName: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new SignInAppError(`${endpointName} couldn't be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Calls one of GitHub's or Google's APIs and reads its JSON answer. */
async function fetchJson<T>(endpointName: string, url: string, init: RequestInit): Promise<T> {
  const response = await send(endpointName, url, init);
  if (!response.ok) throw new SignInAppError(`${endpointName} answered ${response.status}`);
  return (await response.json()) as T;
}

/** Exchanges the code for an access token. GitHub reports errors with 200 and an `error` field, Google with an error status and body. */
async function fetchAccessToken(endpointName: string, url: string, body: URLSearchParams, headers: Record<string, string>): Promise<string> {
  const response = await send(endpointName, url, { method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body });
  const answer = (await response.json().catch(() => null)) as { access_token?: unknown; error?: unknown } | null;
  if (typeof answer?.error === "string") throw new SignInAppCodeError(endpointName, answer.error);
  if (!response.ok) throw new SignInAppError(`${endpointName} answered ${response.status}`);
  if (typeof answer?.access_token !== "string" || !answer.access_token) throw new SignInAppError(`${endpointName} returned no access token`);
  return answer.access_token;
}

const GITHUB: SignInAppConfig = {
  authorizeUrl: "https://github.com/login/oauth/authorize",
  scope: "read:user user:email",
  readClient: readGitHubClient,
  async fetchEmails({ code, codeVerifier, redirectUri, clientId, clientSecret }) {
    const accessToken = await fetchAccessToken(
      "GitHub's token endpoint",
      "https://github.com/login/oauth/access_token",
      new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: codeVerifier }),
      { accept: "application/json" },
    );
    const emails = await fetchJson<{ email: string; verified: boolean }[]>("GitHub's emails endpoint", "https://api.github.com/user/emails", {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/vnd.github+json", "user-agent": "yt-mcp" },
    });
    return emails.map((e) => ({ email: e.email, isVerified: e.verified === true }));
  },
};

const GOOGLE: SignInAppConfig = {
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  scope: "openid email",
  // The YouTube Connector App's Google client serves sign-in too.
  async readClient(env) {
    const app = await readConnectorApp(env, "youtube");
    return typeof app?.clientId === "string" && typeof app.clientSecret === "string" ? { clientId: app.clientId, clientSecret: app.clientSecret } : null;
  },
  async fetchEmails({ code, codeVerifier, redirectUri, clientId, clientSecret }) {
    const accessToken = await fetchAccessToken(
      "Google's token endpoint",
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
      {},
    );
    const user = await fetchJson<{ email?: string; email_verified?: boolean }>("Google's userinfo endpoint", "https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return user.email ? [{ email: user.email, isVerified: user.email_verified === true }] : [];
  },
};

/** The config for each sign-in app. */
export const SIGN_IN_APP_CONFIGS: Record<SignInProviderId, SignInAppConfig> = { github: GITHUB, google: GOOGLE };
