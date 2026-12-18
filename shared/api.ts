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
  Account,
  AccountId,
  ActivityEntryId,
  BudgetCheck,
  BudgetStatus,
  Delivery,
  DeliveryId,
  JsonObject,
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
  ProviderId,
  Schedule,
} from "./domain";
import type { ComposerHints, ContentLimits, Field, FieldValues, RateLimit, SetupGuide } from "./provider-data";

// ---------- errors ----------

/** Every error code the API and MCP tools return. */
export const API_ERROR_CODES = [
  "unauthenticated",
  "forbidden",
  "not_found",
  "validation",
  "conflict",
  "rate_limited",
  "provider_app_missing",
  "needs_reconnect",
  "media_deleted",
  "key_mismatch",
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
  provider_app_missing: 409,
  needs_reconnect: 409,
  media_deleted: 409,
  key_mismatch: 503,
  internal: 500,
} as const satisfies Record<ApiErrorCode, number>;

/** The body of every error response. */
export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Dotted path of the offending input, e.g. "optionsByProvider.youtube.title"; null when not about one field. */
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

/** One Provider in a list. */
export interface ProviderSummary {
  id: ProviderId;
  name: string;
  icon: string;
  summary: string;
  /** True once the Provider App's required fields are saved; always true when no app is needed. */
  isAppConfigured: boolean;
  accountCount: number;
  content: ContentLimits;
  /** The Provider's options as JSON Schema, for generating the composer's fields. */
  optionsSchema: JsonObject;
  /** True when the composer must load each Account's hints before posting (TikTok's creator info). */
  hasComposerHints: boolean;
  /** Dashboard page that sets the Provider up and connects Accounts. */
  setupUrl: string;
}

/** Everything the setup wizard and composer need about one Provider. */
export interface ProviderDetail extends ProviderSummary {
  guide: SetupGuide;
  appFields: Field[];
  /** Saved values of non-secret fields, so the form can show them. */
  appValues: FieldValues;
  /** Keys of secret fields that have a saved value; their values are never sent. */
  savedSecretKeys: string[];
  connectKind: "oauth" | "credentials";
  credentialFields: Field[];
  /** Where the network must redirect after sign-in; null for credential Providers. */
  callbackUrl: string | null;
  rateLimits: RateLimit[];
}

/** One Account in a list. */
export interface AccountSummary extends Account {
  /** Whole days until the Account must be reconnected; null when it refreshes itself. */
  reconnectInDays: number | null;
  budgets: BudgetStatus[];
}

/** One Post in a list. */
export interface PostSummary extends Post {
  deliveries: Pick<Delivery, "id" | "accountId" | "providerId" | "status" | "url">[];
  thumbnailUrls: string[];
}

/** One Post with everything about it. Also what MCP post tools return. */
export interface PostDetail {
  post: Post;
  deliveries: Delivery[];
  media: Media[];
  events: PostEvent[];
}

/** Whether optional email is switched on. */
export interface EmailStatus {
  /** False when the EMAIL binding or EMAIL_FROM is missing; email is then off. */
  isConfigured: boolean;
  from: string | null;
  recipients: string[];
}

/** An MCP client the user authorised. */
export interface McpClient {
  id: McpClientId;
  name: string;
  /** The OAuth client_id: a Client ID Metadata Document URL or a registered id. */
  oauthClientId: string;
  authorizedByEmail: string;
  createdAt: Millis;
  lastUsedAt: Millis | null;
}

/** Approving or declining an MCP client on the approval page. */
export interface McpConsentRequest {
  /** The handle /authorize put in the page's URL; it works once, in this browser. */
  handle: string;
  decision: "approve" | "deny";
}

/** Instance-wide settings. */
export interface Settings {
  timezone: string;
  email: EmailStatus;
  mediaStorage: MediaStorage;
}

/** Stored Media against the limit uploads are refused past. */
export interface MediaStorage {
  usedBytes: number;
  limitBytes: number;
}

/** Everything the dashboard loads on start. */
export interface Bootstrap {
  user: { email: string };
  instanceUrl: string;
  settings: Settings;
  providers: ProviderSummary[];
  accounts: AccountSummary[];
  unreadNotificationCount: number;
  /** Every configuration problem, warnings included; only signed-in users see these. */
  configurationProblems: ConfigurationProblem[];
}

/** What a caller sends to create a Post; also the fields a change may send. */
export interface PostInput {
  text: string;
  textByProvider?: Partial<Record<ProviderId, string>>;
  accountIds: AccountId[];
  mediaIds?: MediaId[];
  optionsByProvider?: Partial<Record<ProviderId, JsonObject>>;
  schedule: Schedule;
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
  "post_update",
  "post_delete",
  "post_retry",
  "post_duplicate",
  "account_connect",
  "account_update",
  "account_remove",
  "provider_app_save",
  "provider_app_remove",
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
export const ACTIVITY_TARGET_KINDS = ["post", "account", "provider_app", "settings", "media", "mcp_client"] as const;
/** What kind of thing an Activity entry is about. */
export type ActivityTargetKind = (typeof ACTIVITY_TARGET_KINDS)[number];

/** Whether the action worked. */
export const ACTIVITY_OUTCOMES = ["ok", "failed"] as const;
/** Whether the action worked. */
export type ActivityOutcome = (typeof ACTIVITY_OUTCOMES)[number];

/** How an action arrived and from where: the same for every entry one request writes. */
export interface ActivitySource {
  via: ActivityVia;
  /** The AI client's OAuth client ID and name; null for the dashboard. */
  clientId: string | null;
  clientName: string | null;
  ip: string | null;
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

/** One action in the signed-in user's own Activity. */
export interface ActivityEntry extends ActivitySource {
  id: ActivityEntryId;
  at: Millis;
  action: ActivityAction;
  target: ActivityTarget | null;
  /** True when the target is a Post or Account that no longer exists, so there's nothing to open. */
  isTargetDeleted: boolean;
  /** Action-specific facts, such as the Post mode or the changed settings' names. */
  detail: JsonObject | null;
  outcome: ActivityOutcome;
  /** A short reason when the outcome is failed. */
  failure: string | null;
}

/** The services people sign in with. */
export const SIGN_IN_PROVIDERS = ["github", "google"] as const;
/** A service people sign in with. */
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** A sign-in provider's name and the two Worker secrets that hold its sign-in app. */
export interface SignInApp {
  name: string;
  idVariable: string;
  secretVariable: string;
}

/** Each sign-in provider's sign-in app. */
export const SIGN_IN_APPS = {
  github: { name: "GitHub", idVariable: "AUTH_GITHUB_ID", secretVariable: "AUTH_GITHUB_SECRET" },
  google: { name: "Google", idVariable: "AUTH_GOOGLE_ID", secretVariable: "AUTH_GOOGLE_SECRET" },
} as const satisfies Record<SignInProvider, SignInApp>;

/** Where Worker secrets are set in the Cloudflare dashboard. */
export const CLOUDFLARE_SECRETS_PATH = "Workers & Pages › fanout › Settings › Variables and Secrets";
/** Opens that page; Cloudflare fills in the signed-in account for `:account`. */
export const CLOUDFLARE_SECRETS_URL = "https://dash.cloudflare.com/?to=/:account/workers/services/view/fanout/production/settings";

/** An ENCRYPTION_KEY shorter than this is weak (32 random bytes encode to 44 base64 characters). */
export const MIN_ENCRYPTION_KEY_LENGTH = 32;
/** The media storage limit without MEDIA_STORAGE_LIMIT_GB: small, so an instance is tried out before it grows. */
export const DEFAULT_MEDIA_STORAGE_LIMIT_GB = 1;
/** R2's free storage per account; above it R2 bills rather than stops. */
export const R2_FREE_STORAGE_GB = 10;

/** Whether sign-in works yet; before it does, only the public setup page is shown. */
export interface SetupState {
  /** True when there are no blocking configuration problems. */
  isSignInConfigured: boolean;
  /** Sign-in apps whose id and secret are both set. */
  signInProviders: SignInProvider[];
  /** Blocking configuration problems only; empty once sign-in works, so a working instance reveals nothing. */
  configurationProblems: ConfigurationProblem[];
  /** True when ENCRYPTION_KEY is missing or too short on a fresh instance, so the setup page offers a new key. */
  needsEncryptionKey: boolean;
  /** Callback URLs to register with GitHub and Google. */
  callbackUrls: { github: string; google: string };
}

/** How bad a configuration problem is: blocking stops sign-in, a warning leaves Fanout running. */
export const CONFIGURATION_PROBLEM_SEVERITIES = ["blocking", "warning"] as const;
/** One of CONFIGURATION_PROBLEM_SEVERITIES. */
export type ConfigurationProblemSeverity = (typeof CONFIGURATION_PROBLEM_SEVERITIES)[number];

/** What kind of configuration problem it is: stable, unlike the message. */
export const CONFIGURATION_PROBLEM_CODES = [
  "binding_missing",
  "allowlist_missing",
  "email_list_invalid",
  "encryption_key_missing",
  "encryption_key_weak",
  "key_mismatch",
  "sign_in_app_missing",
  "sign_in_app_incomplete",
  "email_incomplete",
  "email_from_invalid",
  "media_storage_limit_invalid",
  "media_storage_limit_above_free_tier",
] as const;
/** One of CONFIGURATION_PROBLEM_CODES. */
export type ConfigurationProblemCode = (typeof CONFIGURATION_PROBLEM_CODES)[number];

/** A Worker variable, secret or binding that is missing or wrong. Never includes the value. */
export interface ConfigurationProblem {
  code: ConfigurationProblemCode;
  /** The variable's or binding's name. */
  variable: string;
  severity: ConfigurationProblemSeverity;
  /** What's wrong, in plain words. */
  message: string;
  /** What to do about it. */
  fix: string;
}

/** The signed-in user, if any. */
export interface Session {
  isSignedIn: boolean;
  email: string | null;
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
  "GET /api/session": Route<{ res: Session }>;
  // GET /auth/:signInProvider/start and /auth/:signInProvider/callback are browser redirects, not JSON.
  "POST /api/session/sign-out": Route<{ res: NoContent }>;

  // signed in
  "GET /api/bootstrap": Route<{ res: Bootstrap }>;
  "GET /api/providers": Route<{ res: ProviderSummary[] }>;
  "GET /api/providers/:providerId": Route<{ params: { providerId: ProviderId }; res: ProviderDetail }>;
  "PUT /api/providers/:providerId/app": Route<{ params: { providerId: ProviderId }; body: { values: FieldValues }; res: ProviderDetail }>;
  "DELETE /api/providers/:providerId/app": Route<{ params: { providerId: ProviderId }; res: NoContent }>;
  /** OAuth Providers return a URL to send the browser to; credential Providers connect at once. Error: provider_app_missing. */
  "POST /api/providers/:providerId/connect": Route<{
    params: { providerId: ProviderId };
    body: { values?: FieldValues; reconnectAccountId?: AccountId };
    res: { redirectUrl: string } | { accounts: AccountSummary[] };
  }>;

  "GET /api/accounts": Route<{ res: AccountSummary[] }>;
  "PATCH /api/accounts/:accountId": Route<{ params: { accountId: AccountId }; body: { label?: string }; res: AccountSummary }>;
  "DELETE /api/accounts/:accountId": Route<{ params: { accountId: AccountId }; res: NoContent }>;
  /** Read when the Account is picked in the composer. Error: needs_reconnect. */
  "GET /api/accounts/:accountId/composer-hints": Route<{ params: { accountId: AccountId }; res: ComposerHints }>;

  /** Whether Posts to these Accounts at this time fit their Budgets, so the composer can warn first. */
  "POST /api/budgets/check": Route<{ body: { accountIds: AccountId[]; at: Millis }; res: BudgetCheck[] }>;

  "GET /api/posts": Route<{
    query: { status?: PostStatus; accountId?: AccountId; providerId?: ProviderId; search?: string; cursor?: string; limit?: number };
    res: Page<PostSummary>;
  }>;
  /** Errors: validation, provider_app_missing, needs_reconnect. */
  "POST /api/posts": Route<{ body: PostInput; res: PostDetail }>;
  "GET /api/posts/:postId": Route<{ params: { postId: PostId }; res: PostDetail }>;
  /** Only drafts and scheduled Posts. Error: conflict once publishing has started. */
  "PATCH /api/posts/:postId": Route<{ params: { postId: PostId }; body: Partial<PostInput>; res: PostDetail }>;
  "DELETE /api/posts/:postId": Route<{ params: { postId: PostId }; res: NoContent }>;
  /**
   * One manual attempt for each failed Delivery named (every failed one when omitted), with no
   * automatic retries after it. Errors: conflict (not failed, or already running), needs_reconnect, media_deleted.
   */
  "POST /api/posts/:postId/retry": Route<{ params: { postId: PostId }; body: { deliveryIds?: DeliveryId[] }; res: PostDetail }>;
  /** A new draft from an existing Post. Error: media_deleted when media is asked for but gone. */
  "POST /api/posts/:postId/duplicate": Route<{ params: { postId: PostId }; body: { shouldCopyMedia: boolean }; res: PostDetail }>;

  /** Raw body upload; headers carry content-type, content-length and x-filename (percent-encoded). */
  "POST /api/media": Route<{ body: RawBytes; res: Media }>;
  /** The browser-made WebP thumbnail, at most 64 KB. */
  "PUT /api/media/:mediaId/thumbnail": Route<{ params: { mediaId: MediaId }; body: RawBytes; res: Media }>;

  "GET /api/notifications": Route<{ query: { cursor?: string }; res: Page<Notification> }>;
  "POST /api/notifications/mark-read": Route<{ body: { ids: NotificationId[] | "all" }; res: NoContent }>;

  /** The signed-in user's own Activity, newest first. */
  "GET /api/activity": Route<{ query: { cursor?: string }; res: Page<ActivityEntry> }>;

  "GET /api/settings": Route<{ res: Settings }>;
  "PATCH /api/settings": Route<{ body: { timezone?: string }; res: Settings }>;
  /** Sends a test email. Error: conflict when email isn't configured. */
  "POST /api/settings/test-email": Route<{ res: { sentTo: string[] } }>;

  /** The approval page's decision; the browser then goes to redirectTo, back to the client. */
  "POST /api/mcp-consent": Route<{ body: McpConsentRequest; res: { redirectTo: string } }>;
  "GET /api/mcp-clients": Route<{ res: McpClient[] }>;
  "DELETE /api/mcp-clients/:mcpClientId": Route<{ params: { mcpClientId: McpClientId }; res: NoContent }>;
}

/** A route key, e.g. "POST /api/posts". */
export type ApiRoute = keyof ApiRoutes;
/** The response body of a route. */
export type ApiResponse<R extends ApiRoute> = ApiRoutes[R]["res"];
