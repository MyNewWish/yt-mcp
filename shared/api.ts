// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The internal JSON API between the Worker and the dashboard (same origin, session cookie), and the
 * response shapes the MCP tools share with it. There is no public REST API.
 *
 * `ApiRoutes` maps "METHOD /path" to its params, query, body and response, so the dashboard's client
 * and the Worker's handlers are checked against one table. Rules: CODING_STANDARDS.md section 4.
 */
import type {
  Channel,
  ChannelId,
  Connection,
  ConnectionId,
  FieldSettings,
  ActivityEntryId,
  BudgetStatus,
  JsonObject,
  JsonValue,
  McpClientId,
  Media,
  MediaId,
  Millis,
  Notification,
  NotificationId,
  Post,
  PostEvent,
  PostId,
  PostStatus,
  ConnectorId,
} from "./domain";
import type { ContentLimits, Field, FieldValues, RateLimit, SetupGuide } from "./connector-data";

// ---------- errors ----------

/** Every error code the API and MCP tools return. */
export const API_ERROR_CODES = [
  "unauthenticated",
  "forbidden",
  "not_found",
  "validation",
  "conflict",
  "rate_limited",
  "connector_app_missing",
  "needs_reconnect",
  "media_deleted",
  "key_mismatch",
  "not_configured",
  "internal",
] as const;
/** An error code. */
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** The HTTP status each error code is sent with. */
export const API_ERROR_STATUS = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation: 400,
  conflict: 409,
  rate_limited: 429,
  connector_app_missing: 409,
  needs_reconnect: 409,
  media_deleted: 409,
  key_mismatch: 503,
  not_configured: 503,
  internal: 500,
} as const satisfies Record<ApiErrorCode, number>;

/** The body of every error response. */
export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Dotted path of the offending input, e.g. "optionsByConnector.youtube.title"; null when not about one field. */
    field: string | null;
  };
}

/** Returned when the request can only succeed after the user does something in a browser. */
export interface NeedsBrowser {
  needsBrowser: true;
  /** Dashboard page where the user can finish it. */
  url: string;
  message: string;
}

// ---------- shapes ----------

/** One Connector in a list. */
export interface ConnectorSummary {
  id: ConnectorId;
  name: string;
  icon: string;
  summary: string;
  /** True once the Connector App's required fields are saved; always true when no app is needed. */
  isAppConfigured: boolean;
  channelCount: number;
  content: ContentLimits;
  /** The Connector's options as JSON Schema, for generating the composer's fields. */
  optionsSchema: JsonObject;
  /** True when the composer must load each Channel's hints before posting (TikTok's creator info). */
  hasComposerHints: boolean;
  /** Dashboard page that sets the Connector up and connects Channels. */
  setupUrl: string;
}

/** Everything the setup wizard and composer need about one Connector. */
export interface ConnectorDetail extends ConnectorSummary {
  guide: SetupGuide;
  appFields: Field[];
  /** Saved values of non-secret fields, so the form can show them. */
  appValues: FieldValues;
  /** Keys of secret fields that have a saved value; their values are never sent. */
  savedSecretKeys: string[];
  connectKind: "oauth" | "credentials";
  credentialFields: Field[];
  /** Where the network must redirect after sign-in; null for credential Connectors. */
  callbackUrl: string | null;
  rateLimits: RateLimit[];
}

/** One Channel in a list. */
export interface ChannelSummary extends Channel {
  /** Whole days until the Channel must be reconnected; null when it refreshes itself. */
  reconnectInDays: number | null;
  budgets: BudgetStatus[];
}

/** One Post in a list, also what list_posted_media returns. */
export interface PostSummary extends Post {
  /** The Channel's label, or null once it was disconnected. */
  channelLabel: string | null;
  /** The field sent as the video's title. */
  title: string;
}

/** What the dashboard sends to post one video to several Channels: for each, exactly its mandatory fields. */
export interface PostInput {
  mediaId: MediaId;
  channelIds: ChannelId[];
  fieldsByChannel: Record<ChannelId, Record<string, JsonValue>>;
}

/** One Post with everything about it. */
export interface PostDetail {
  post: PostSummary;
  /** The video and, when the fields name one, the thumbnail image. */
  media: Media[];
  events: PostEvent[];
}

/** An MCP client an allowed email approved. */
export interface McpClient {
  id: McpClientId;
  name: string;
  /** The OAuth client_id: a Client ID Metadata Document URL or a registered id. */
  oauthClientId: string;
  approvedByEmail: string;
  createdAt: Millis;
}

/** Approving or declining an MCP client on the approval page. */
export interface McpConsentInput {
  /** The handle /authorize put in the page's URL; it works once, in this browser. */
  handle: string;
  decision: "approve" | "deny";
}

/** How people get in, chosen at setup: signing in with Google or GitHub, or no sign-in at all. */
export const ACCESS_MODES = ["sign_in", "open"] as const;
/** One of ACCESS_MODES. With "open", anything that can reach the port can use the dashboard and /mcp. */
export type AccessMode = (typeof ACCESS_MODES)[number];

/** Instance-wide settings. */
export interface Settings {
  timezone: string;
  accessMode: AccessMode;
  /** Who may sign in, lowercased. */
  allowedEmails: string[];
  /** The GitHub sign-in app's client ID; null when there is none. Its secret is never shown. */
  githubClientId: string | null;
}

/** A change to Settings; a part left out stays as it is. */
export interface SettingsInput {
  timezone?: string;
  /** Switching to "sign_in" needs at least one allowed email. */
  access?: AccessMode;
  allowedEmails?: string[];
  /** A new or replaced GitHub sign-in app, or null to remove it. */
  github?: { clientId: string; clientSecret: string } | null;
}

/** Everything the dashboard loads on start. */
export interface Bootstrap {
  /** The signed-in user; null with no sign-in. */
  user: { email: string } | null;
  instanceUrl: string;
  settings: Settings;
  connectors: ConnectorSummary[];
  channels: ChannelSummary[];
  unreadNotificationCount: number;
  /** Every configuration problem, warnings included. */
  configurationProblems: ConfigurationProblem[];
}

/** A page of a list. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// ---------- activity ----------

/** Every action an Activity entry can record. */
export const ACTIVITY_ACTIONS = [
  "sign_in",
  "sign_in_refused",
  "sign_out",
  "post_create",
  "post_delete",
  "post_retry",
  "post_media_delete",
  "channel_connect",
  "channel_update",
  "connection_remove",
  "connector_app_save",
  "connector_app_remove",
  "settings_update",
  "media_upload",
  "mcp_client_approve",
  "mcp_client_deny",
  "mcp_client_revoke",
] as const;
/** An action an Activity entry records. */
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/** How an action arrived: a dashboard session, or an approved AI client over MCP. */
export const ACTIVITY_VIAS = ["dashboard", "mcp"] as const;
/** How an action arrived. */
export type ActivityVia = (typeof ACTIVITY_VIAS)[number];

/** What kind of thing an Activity entry is about. */
export const ACTIVITY_TARGET_KINDS = ["post", "channel", "connection", "connector_app", "settings", "media", "mcp_client"] as const;
/** What kind of thing an Activity entry is about. */
export type ActivityTargetKind = (typeof ACTIVITY_TARGET_KINDS)[number];

/** Whether the action worked. */
export const ACTIVITY_OUTCOMES = ["ok", "failed"] as const;
/** Whether the action worked. */
export type ActivityOutcome = (typeof ACTIVITY_OUTCOMES)[number];

/** How an action arrived and from where: the same for every entry one request writes. */
export interface ActivitySource {
  /** Who was signed in, or the email that approved the AI client; null when there is none. */
  email: string | null;
  via: ActivityVia;
  /** The AI client's OAuth client ID and the name it was approved under; null for the dashboard. */
  clientId: string | null;
  clientName: string | null;
  /** The address the request came from, as the server's socket saw it. */
  ip: string | null;
  /** Always null since v2: a local server has no way to know it. */
  country: string | null;
  userAgent: string | null;
}

/** What an Activity entry is about. */
export interface ActivityTarget {
  kind: ActivityTargetKind;
  id: string | null;
  /** The target's name when the entry was written, kept after the target is deleted. */
  label: string | null;
}

/** One action in the Activity. */
export interface ActivityEntry extends ActivitySource {
  id: ActivityEntryId;
  at: Millis;
  action: ActivityAction;
  target: ActivityTarget | null;
  /** True when the target is a Post or Channel that no longer exists, so there's nothing to open. */
  isTargetDeleted: boolean;
  /** Action-specific facts, such as the Post mode or the changed settings' names. */
  detail: JsonObject | null;
  outcome: ActivityOutcome;
  /** A short reason when the outcome is failed. */
  failure: string | null;
}

/** An ENCRYPTION_KEY shorter than this is weak (32 random bytes encode to 44 base64 characters). */
export const MIN_ENCRYPTION_KEY_LENGTH = 32;

/** Whether yt-mcp can run yet; before it can, only the setup page is shown. */
export interface SetupState {
  /** True when there are no blocking configuration problems. */
  isReady: boolean;
  /** Blocking configuration problems only. */
  configurationProblems: ConfigurationProblem[];
  /** True when ENCRYPTION_KEY is missing or too short on a fresh instance, so the setup page offers a new key. */
  needsEncryptionKey: boolean;
  /** First-run setup: open until the first sign-in. Its code is only ever in the log. */
  setup: { isOpen: boolean; redirectUris: { youtube: string; google: string; github: string } };
  /** How one may sign in: Google once its client is saved, GitHub once its app is. */
  signInProviders: SignInProviderId[];
  /** How people get in; null until setup is saved. */
  accessMode: AccessMode | null;
}

/** A way to sign in to the dashboard and approve MCP clients. */
export type SignInProviderId = "google" | "github";

/** First-run setup, sent with the code from the log. */
export interface SetupInput {
  code: string;
  /** "sign_in" when left out. */
  access?: AccessMode;
  google: { clientId: string; clientSecret: string };
  /** Required with "sign_in". */
  allowedEmails?: string[];
  github?: { clientId: string; clientSecret: string } | null;
}

/** How bad a configuration problem is: blocking stops yt-mcp, a warning leaves it running. */
export const CONFIGURATION_PROBLEM_SEVERITIES = ["blocking", "warning"] as const;
/** One of CONFIGURATION_PROBLEM_SEVERITIES. */
export type ConfigurationProblemSeverity = (typeof CONFIGURATION_PROBLEM_SEVERITIES)[number];

/** What kind of configuration problem it is: stable, unlike the message. */
export const CONFIGURATION_PROBLEM_CODES = [
  "data_folder_unwritable",
  "database_unusable",
  "encryption_key_weak",
  "key_mismatch",
] as const;
/** One of CONFIGURATION_PROBLEM_CODES. */
export type ConfigurationProblemCode = (typeof CONFIGURATION_PROBLEM_CODES)[number];

/** An environment variable or the data folder, missing or wrong. Never includes a secret's value. */
export interface ConfigurationProblem {
  code: ConfigurationProblemCode;
  /** The variable's name, or the data folder's or database's path. */
  variable: string;
  severity: ConfigurationProblemSeverity;
  /** What's wrong, in plain words. */
  message: string;
  /** What to do about it. */
  fix: string;
}

// ---------- routes ----------

type Route<T extends { params?: object; query?: object; body?: unknown; res: unknown }> = T;
/** 204 with no body. */
type NoContent = null;
/** The request body is the raw file bytes, not JSON. */
type RawBytes = "raw_bytes";

/** Every route of the internal API. */
export interface ApiRoutes {
  // public
  "GET /api/setup": Route<{ res: SetupState }>;
  /** Whether a setup code is right, without saving. Errors: forbidden (wrong), rate_limited, conflict (setup is done). */
  "POST /api/setup/check": Route<{ body: { code: string }; res: NoContent }>;
  /** Saves first-run setup; with access "open" it also closes setup. Errors: as the check, and validation. */
  "PUT /api/setup": Route<{ body: SetupInput; res: NoContent }>;
  // GET /auth/:signInProvider/start and /auth/:signInProvider/callback are browser redirects, not JSON.
  "POST /auth/sign-out": Route<{ res: NoContent }>;

  // dashboard
  "GET /api/bootstrap": Route<{ res: Bootstrap }>;
  "GET /api/connectors": Route<{ res: ConnectorSummary[] }>;
  "GET /api/connectors/:connectorId": Route<{ params: { connectorId: ConnectorId }; res: ConnectorDetail }>;
  "PUT /api/connectors/:connectorId/app": Route<{ params: { connectorId: ConnectorId }; body: { values: FieldValues }; res: ConnectorDetail }>;
  "DELETE /api/connectors/:connectorId/app": Route<{ params: { connectorId: ConnectorId }; res: NoContent }>;
  /** OAuth Connectors return a URL to send the browser to; credential Connectors connect at once. Error: connector_app_missing. */
  "POST /api/connectors/:connectorId/connect": Route<{
    params: { connectorId: ConnectorId };
    body: { values?: FieldValues; reconnectChannelId?: ChannelId };
    res: { redirectUrl: string } | { channels: ChannelSummary[] };
  }>;

  "GET /api/channels": Route<{ res: ChannelSummary[] }>;
  /** Errors: validation (with the field, e.g. "fieldSettings.defaults.title"), not_found. */
  "PATCH /api/channels/:channelId": Route<{ params: { channelId: ChannelId }; body: { label?: string; isPaused?: boolean; fieldSettings?: FieldSettings }; res: ChannelSummary }>;
  "GET /api/connections": Route<{ res: Connection[] }>;
  "DELETE /api/connections/:connectionId": Route<{ params: { connectionId: ConnectionId }; res: NoContent }>;
  "GET /api/posts": Route<{ query: { status?: PostStatus; channelId?: ChannelId; cursor?: string; limit?: number }; res: Page<PostSummary> }>;
  /** One Post per Channel, made only when every Channel accepts. Errors: validation and others naming the field, e.g. "fieldsByChannel.<channelId>.title"; not_found for an unknown or paused Channel. */
  "POST /api/posts": Route<{ body: PostInput; res: { posts: PostSummary[] } }>;
  "GET /api/posts/:postId": Route<{ params: { postId: PostId }; res: PostDetail }>;
  /** Deletes the Post and its stored video, stopping an upload in progress. */
  "DELETE /api/posts/:postId": Route<{ params: { postId: PostId }; res: NoContent }>;
  /** One manual attempt for a failed Post, with no automatic retries after it. Errors: conflict (not failed), needs_reconnect, media_deleted. */
  "POST /api/posts/:postId/retry": Route<{ params: { postId: PostId }; res: PostDetail }>;
  /** Deletes a failed Post's video (and thumbnail image) unless another Post still uploads it; the Post stays. Errors: conflict (not failed). */
  "DELETE /api/posts/:postId/media": Route<{ params: { postId: PostId }; res: PostDetail }>;

  /** Raw body upload; headers carry content-type, content-length and x-filename (percent-encoded). */
  "POST /api/media": Route<{ body: RawBytes; res: Media }>;
  /** The browser-made WebP thumbnail, at most 64 KB. */
  "PUT /api/media/:mediaId/thumbnail": Route<{ params: { mediaId: MediaId }; body: RawBytes; res: Media }>;

  "GET /api/notifications": Route<{ query: { cursor?: string }; res: Page<Notification> }>;
  "POST /api/notifications/mark-read": Route<{ body: { ids: NotificationId[] | "all" }; res: NoContent }>;

  /** The Activity, newest first. */
  "GET /api/activity": Route<{ query: { cursor?: string }; res: Page<ActivityEntry> }>;

  "GET /api/settings": Route<{ res: Settings }>;
  /** Errors: validation (also a switch to sign-in with no allowed email), and conflict when the change would remove the caller's own email. */
  "PATCH /api/settings": Route<{ body: SettingsInput; res: Settings }>;

  /** The approval page's decision; the browser then goes to redirectTo, back to the client. Error: validation (expired, used, or another browser). */
  "POST /api/mcp-consent": Route<{ body: McpConsentInput; res: { redirectTo: string } }>;
  "GET /api/mcp-clients": Route<{ res: McpClient[] }>;
  "DELETE /api/mcp-clients/:mcpClientId": Route<{ params: { mcpClientId: McpClientId }; res: NoContent }>;
}

/** A route key, e.g. "POST /api/posts". */
export type ApiRoute = keyof ApiRoutes;
/** The response body of a route. */
export type ApiResponse<R extends ApiRoute> = ApiRoutes[R]["res"];
