// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * What the app runs on: its storage in the data folder and its configuration. Secrets come from the
 * process environment: never from the repo or the database, and never changeable from inside the app.
 */
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { ConfigurationProblem } from "../shared/api";
import type { UploadQueue } from "./scheduler/upload-queue";
import type { MediaFolder } from "./storage/media-folder";
import type { SqliteDatabase } from "./storage/sqlite-database";
import type { SqliteKV } from "./storage/sqlite-kv";

/** DB, MEDIA and OAUTH_KV are absent when the data folder couldn't be opened; DATA_FOLDER_PROBLEM says why. */
export interface Env {
  DB: SqliteDatabase;
  /** Uploaded media and thumbnails. */
  MEDIA: MediaFolder;
  /** Posts waiting to upload. */
  UPLOADS: UploadQueue;
  /** workers-oauth-provider's storage for MCP clients, grants and tokens. Nothing else writes here. */
  OAUTH_KV: SqliteKV;
  /** Set by workers-oauth-provider on requests it hands to the app: the MCP authorisation helpers. */
  OAUTH_PROVIDER?: OAuthHelpers;
  /** Why the data folder couldn't be opened at start, if it couldn't. */
  DATA_FOLDER_PROBLEM?: ConfigurationProblem;

  /** Encrypts tokens and Connector App secrets; signs media and upload URLs. Never replaced by setup. */
  ENCRYPTION_KEY: string;
  /** "1" reopens first-run setup with a new code, once per start; nothing saved is lost. */
  YT_MCP_SETUP?: string;
}
