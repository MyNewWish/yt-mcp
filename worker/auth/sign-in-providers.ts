// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** How the Worker talks to GitHub and Google to learn who is signing in. */
import type { SignInProvider } from "../../shared/api";
import type { Env } from "../env";

/** An email the sign-in provider returned, and whether it verified it. */
export interface ProviderEmail {
  email: string;
  isVerified: boolean;
}

/** What one sign-in provider needs. */
interface SignInProviderConfig {
  authorizeUrl: string;
  scope: string;
  readClient(env: Env): { clientId: string; clientSecret: string };
  /** Exchanges the code and returns the account's emails. */
  fetchEmails(input: { code: string; codeVerifier: string; redirectUri: string; clientId: string; clientSecret: string }): Promise<ProviderEmail[]>;
}

/** Thrown when the provider answers with something unusable. */
export class SignInProviderError extends Error {}

/**
 * OAuth error codes that mean GitHub or Google turned down Fanout's sign-in app itself (a wrong id or secret, an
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

/** Thrown when the provider answers with an OAuth error code; `code` is the provider's own and holds no secret. */
export class SignInProviderCodeError extends SignInProviderError {
  constructor(
    endpointName: string,
    readonly code: string,
  ) {
    super(`${endpointName} answered ${code}`);
  }
}

/** Calls the provider; a network failure becomes a SignInProviderError. */
async function send(endpointName: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new SignInProviderError(`${endpointName} couldn't be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Calls one of the provider's APIs and reads its JSON answer. */
async function fetchJson<T>(endpointName: string, url: string, init: RequestInit): Promise<T> {
  const response = await send(endpointName, url, init);
  if (!response.ok) throw new SignInProviderError(`${endpointName} answered ${response.status}`);
  return (await response.json()) as T;
}

/** Exchanges the code for an access token. GitHub reports errors with 200 and an `error` field, Google with an error status and body. */
async function fetchAccessToken(endpointName: string, url: string, body: URLSearchParams, headers: Record<string, string>): Promise<string> {
  const response = await send(endpointName, url, { method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body });
  const answer = (await response.json().catch(() => null)) as { access_token?: unknown; error?: unknown } | null;
  if (typeof answer?.error === "string") throw new SignInProviderCodeError(endpointName, answer.error);
  if (!response.ok) throw new SignInProviderError(`${endpointName} answered ${response.status}`);
  if (typeof answer?.access_token !== "string" || !answer.access_token) throw new SignInProviderError(`${endpointName} returned no access token`);
  return answer.access_token;
}

const GITHUB: SignInProviderConfig = {
  authorizeUrl: "https://github.com/login/oauth/authorize",
  scope: "read:user user:email",
  readClient: (env) => ({ clientId: env.AUTH_GITHUB_ID ?? "", clientSecret: env.AUTH_GITHUB_SECRET ?? "" }),
  async fetchEmails({ code, codeVerifier, redirectUri, clientId, clientSecret }) {
    const accessToken = await fetchAccessToken(
      "GitHub's token endpoint",
      "https://github.com/login/oauth/access_token",
      new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: codeVerifier }),
      { accept: "application/json" },
    );
    const emails = await fetchJson<{ email: string; verified: boolean }[]>("GitHub's emails endpoint", "https://api.github.com/user/emails", {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/vnd.github+json", "user-agent": "fanout" },
    });
    return emails.map((e) => ({ email: e.email, isVerified: e.verified === true }));
  },
};

const GOOGLE: SignInProviderConfig = {
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  scope: "openid email",
  readClient: (env) => ({ clientId: env.AUTH_GOOGLE_ID ?? "", clientSecret: env.AUTH_GOOGLE_SECRET ?? "" }),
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

/** The config for each sign-in provider. */
export const SIGN_IN_PROVIDER_CONFIGS: Record<SignInProvider, SignInProviderConfig> = { github: GITHUB, google: GOOGLE };
