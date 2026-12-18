// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker's bindings and deploy-time configuration. Secrets live in Cloudflare only: never in the
 * repo or the database, and never changeable from inside the app.
 */
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AccountObject } from "./scheduler/account-object";
import type { DeliveryObject } from "./scheduler/delivery-object";

export interface Env {
  DB: D1Database;
  /** Uploaded media and thumbnails. */
  MEDIA: R2Bucket;
  /** workers-oauth-provider storage for MCP clients, grants and tokens. Nothing else writes here (Free: 1,000 writes/day). */
  OAUTH_KV: KVNamespace;
  /** One object per Delivery; its alarm is the schedule. */
  DELIVERY: DurableObjectNamespace<DeliveryObject>;
  /** One object per Account; serialises token refreshes (rotating refresh tokens work only once). */
  ACCOUNT: DurableObjectNamespace<AccountObject>;
  ASSETS: Fetcher;
  /** Set by workers-oauth-provider on requests it hands to the app: the MCP authorisation helpers. */
  OAUTH_PROVIDER?: OAuthHelpers;
  /** Optional Cloudflare Email Service binding. Not in the default config; email is off without it. */
  EMAIL?: SendEmail;

  /** Comma-separated sign-in allowlist, compared case-insensitively. */
  ALLOWED_EMAILS: string;
  /** Encrypts tokens and Provider App secrets; signs media and upload URLs. Never replaced by setup. */
  ENCRYPTION_KEY: string;
  /** Sign-in apps. At least one pair must be set before anyone can sign in. */
  AUTH_GITHUB_ID?: string;
  AUTH_GITHUB_SECRET?: string;
  AUTH_GOOGLE_ID?: string;
  AUTH_GOOGLE_SECRET?: string;
  /** Sender on a domain onboarded to Email Service, e.g. fanout@example.com. Email is off without it. */
  EMAIL_FROM?: string;
  /** Comma-separated recipients; falls back to ALLOWED_EMAILS. Each must be a verified destination on the Free plan. */
  NOTIFY_EMAILS?: string;
  /** How much stored Media Fanout accepts, in GB. Optional; DEFAULT_MEDIA_STORAGE_LIMIT_GB without it. */
  MEDIA_STORAGE_LIMIT_GB?: string;
}
