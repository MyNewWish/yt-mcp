// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker's bindings and configuration. Secrets come from `.dev.vars` (or the container's
 * environment): never from the repo or the database, and never changeable from inside the app.
 */
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { ConnectionObject } from "./scheduler/connection-object";
import type { PostObject } from "./scheduler/post-object";
import type { MaintenanceObject } from "./maintenance/maintenance-object";

export interface Env {
  DB: D1Database;
  /** Uploaded media and thumbnails. */
  MEDIA: R2Bucket;
  /** One object per Post; its alarm runs the Post's Steps. */
  POST: DurableObjectNamespace<PostObject>;
  /** One object per Channel; serialises token refreshes (rotating refresh tokens work only once). */
  CONNECTION: DurableObjectNamespace<ConnectionObject>;
  /** One object; its alarm runs upkeep every 15 minutes. */
  MAINTENANCE: DurableObjectNamespace<MaintenanceObject>;
  ASSETS: Fetcher;
  /** workers-oauth-provider's storage for MCP clients, grants and tokens. Nothing else writes here. */
  OAUTH_KV: KVNamespace;
  /** Set by workers-oauth-provider on requests it hands to the app: the MCP authorisation helpers. */
  OAUTH_PROVIDER?: OAuthHelpers;

  /** Encrypts tokens and Connector App secrets; signs media and upload URLs. Never replaced by setup. */
  ENCRYPTION_KEY: string;
  /** "1" reopens first-run setup with a new code, once per start; nothing saved is lost. */
  YT_MCP_SETUP?: string;
}
