// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Domain entities shared by the Worker, the dashboard and the MCP server.
 * Terms follow GLOSSARY.md; names and shapes follow CODING_STANDARDS.md.
 */

/** A string that can't be mixed up with another kind of id. */
type Id<Brand extends string> = string & { readonly __brand: Brand };

/** Lower-case slug declared by a Connector module, e.g. "bluesky". The one unbranded id (see CODING_STANDARDS.md). */
export type ConnectorId = string;
/** Identifies a Channel. */
export type ChannelId = Id<"ChannelId">;
/** Identifies a Connection. */
export type ConnectionId = Id<"ConnectionId">;
/** Identifies a Post. */
export type PostId = Id<"PostId">;
/** Identifies a Delivery. */
export type DeliveryId = Id<"DeliveryId">;
/** Identifies a Media file. */
export type MediaId = Id<"MediaId">;
/** Identifies a Notification. */
export type NotificationId = Id<"NotificationId">;
/** Identifies an Activity entry. */
export type ActivityEntryId = Id<"ActivityEntryId">;

/** Epoch milliseconds. */
export type Millis = number;

/** Any value that survives JSON. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue };

// ---------- shared error traits ----------

/** How a failure should be handled; shared by Delivery errors, Step results and ConnectorError. */
export interface ErrorTraits {
  /** False when another automatic attempt can't help (rejected content, expired login). */
  isRetryable: boolean;
  /** The Channel must be reconnected before this can succeed. */
  needsReconnect: boolean;
  /** The network said when to come back (Retry-After, usage headers). */
  retryAfterMs: Millis | null;
}

// ---------- channels ----------

/** Whether a Channel (or a Connection) can be posted through: needs_reconnect once every Connection reaching it does. */
export const CHANNEL_STATUSES = ["active", "needs_reconnect"] as const;
/** Whether a Channel can be posted to. */
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** A connected social channel as clients see it. Never carries tokens. */
export interface Channel {
  id: ChannelId;
  connectorId: ConnectorId;
  /** The network's own id for this channel; unique per Connector. */
  platformUserId: string;
  /** User-chosen, to tell similar channels apart. Defaults to the username. */
  label: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  status: ChannelStatus;
  /** When the login stops working and can't refresh itself; null when it refreshes or never expires. */
  reconnectAt: Millis | null;
  createdAt: Millis;
  /** Hidden from the MCP: not listed, not postable, its Posts not listed. The dashboard still shows it. */
  isPaused: boolean;
  fieldSettings: FieldSettings;
}

/** A post field a Channel can make mandatory: the YouTube options plus the description. */
export const FIELD_KEYS = ["title", "description", "tags", "privacy", "isMadeForKids", "categoryId", "thumbnailMediaId"] as const;
/** A post field a Channel can make mandatory. */
export type FieldKey = (typeof FIELD_KEYS)[number];

/**
 * Per Channel: the fields the AI must send (exposed in the MCP; title always) and what the others get.
 * A field that is neither mandatory nor defaulted is left out of the upload (YouTube's own default).
 */
export interface FieldSettings {
  mandatory: FieldKey[];
  defaults: Partial<Record<FieldKey, JsonValue>>;
}

/** A new Channel's Field settings: only the title asked for, public, not made for kids. */
export const DEFAULT_FIELD_SETTINGS: FieldSettings = { mandatory: ["title"], defaults: { privacy: "public", isMadeForKids: false } };

/** A Channel's login, stored encrypted; only Connectors and the scheduler see it. */
export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Millis | null;
  refreshExpiresAt: Millis | null;
  /** A long-lived secret some Connectors log in again with (Bluesky app password). */
  secret: string | null;
}

/** One sign-in to a network, reaching one or more Channels. Never carries tokens. */
export interface Connection {
  id: ConnectionId;
  connectorId: ConnectorId;
  status: ChannelStatus;
  /** When the login stops working and can't refresh itself; null when it refreshes or never expires. */
  reconnectAt: Millis | null;
  connectedAt: Millis;
  channelIds: ChannelId[];
}

/** The server's full Channel, with the login of the Connection it uses. Never sent to a client. */
export interface ChannelRecord extends Channel {
  /** The Connection whose login this is: the most recently connected one that doesn't need reconnecting. */
  connectionId: ConnectionId;
  tokens: Tokens;
  /** Connector-specific data saved at connect time (e.g. Bluesky PDS URL). */
  meta: JsonObject;
}

// ---------- media ----------

/** The only file types accepted, chosen so uploads can't carry active content. */
export const MEDIA_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/quicktime", "video/webm"] as const;
/** An accepted file type. */
export type MediaType = (typeof MEDIA_TYPES)[number];
/** Images and videos follow different limits. */
export type MediaKind = "image" | "video";
/** YouTube's own largest video, 256 GB. Running locally, yt-mcp adds no smaller cap of its own. */
export const MAX_UPLOAD_BYTES = 256 * 1024 ** 3;
/** The largest thumbnail the browser may save: a small WebP. */
export const MAX_THUMBNAIL_BYTES = 64 * 1024;

/** An uploaded image or video. */
export interface Media {
  id: MediaId;
  filename: string;
  type: MediaType;
  kind: MediaKind;
  sizeBytes: number;
  /** Video length, when the uploader could read it; used for limits such as YouTube Shorts. */
  durationMs: number | null;
  width: number | null;
  height: number | null;
  /** Small WebP made in the browser at upload; kept for the life of the Post. Null for MCP uploads. */
  thumbnailUrl: string | null;
  /** Signed and expiring; null once the file is deleted. */
  url: string | null;
  postId: PostId | null;
  createdAt: Millis;
  deletedAt: Millis | null;
}

// ---------- posts and deliveries ----------

/** Where a Post is in its life. */
export const POST_STATUSES = ["draft", "scheduled", "publishing", "published", "partial", "failed"] as const;
/** Where a Post is in its life. */
export type PostStatus = (typeof POST_STATUSES)[number];

/** Where a Delivery is in its life. "postponed" waits for a Budget to reset. */
export const DELIVERY_STATUSES = ["pending", "running", "postponed", "published", "failed"] as const;
/** Where a Delivery is in its life. */
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** When a Post should go out. */
export type Schedule = { kind: "draft" } | { kind: "now" } | { kind: "at"; at: Millis };

/** What the user writes once. */
export interface Post {
  id: PostId;
  text: string;
  /** Text used instead of `text` for one Connector. */
  textByConnector: Partial<Record<ConnectorId, string>>;
  /** Each Connector's options, validated by that Connector's options schema. */
  optionsByConnector: Partial<Record<ConnectorId, JsonObject>>;
  mediaIds: MediaId[];
  status: PostStatus;
  scheduledAt: Millis | null;
  createdAt: Millis;
  updatedAt: Millis;
  publishedAt: Millis | null;
  /** Set once the media files were deleted; re-publishing with media is then impossible. */
  mediaDeletedAt: Millis | null;
}

/** Why a failed Delivery's Retry button is disabled. */
export const RETRY_BLOCKS = ["needs_reconnect", "media_deleted", "connector_app_missing"] as const;
/** Why a failed Delivery's Retry button is disabled. */
export type RetryBlock = (typeof RETRY_BLOCKS)[number];

/** A Delivery's last failure. */
export interface DeliveryError extends ErrorTraits {
  message: string;
}

/** One Post going to one Channel. */
export interface Delivery {
  id: DeliveryId;
  postId: PostId;
  channelId: ChannelId;
  connectorId: ConnectorId;
  status: DeliveryStatus;
  /** Attempts made, including the first. */
  attemptCount: number;
  /** Automatic retries used, at most three; manual retries don't count. */
  autoRetryCount: number;
  /** When the next Step runs; already includes any wait the network asked for. */
  runAt: Millis;
  /** Why it waits, when `status` is "postponed". */
  postponedReason: string | null;
  platformPostId: string | null;
  url: string | null;
  error: DeliveryError | null;
  /** Set on a failed Delivery that can't be retried until the user fixes something. */
  retryBlock: RetryBlock | null;
  updatedAt: Millis;
}

/** Kinds of entries in a Post's timeline. */
export const POST_EVENT_TYPES = ["created", "scheduled", "publishing", "published", "postponed", "retry", "manual_retry", "failed", "media_deleted"] as const;
/** Kinds of entries in a Post's timeline. */
export type PostEventType = (typeof POST_EVENT_TYPES)[number];

/** One entry in a Post's timeline. */
export interface PostEvent {
  type: PostEventType;
  deliveryId: DeliveryId | null;
  message: string | null;
  createdAt: Millis;
}

// ---------- budgets ----------

/** What a Budget counts: posts, uploads, or a network's own quota units (YouTube). */
export const BUDGET_ACTIONS = ["post", "upload", "quota_unit"] as const;
/** What a Budget counts. */
export type BudgetAction = (typeof BUDGET_ACTIONS)[number];
/** How much of each action something uses. */
export type BudgetCost = Partial<Record<BudgetAction, number>>;

/** Remaining allowance for one Channel (or the whole Connector App) and one action. */
export interface BudgetStatus {
  connectorId: ConnectorId;
  /** Null when the limit is shared by every Channel of the Connector App. */
  channelId: ChannelId | null;
  action: BudgetAction;
  limit: number;
  usedCount: number;
  remainingCount: number;
  resetAt: Millis;
  /** "declared" comes from the Connector module; "network" was read from the network's own limit endpoint. */
  source: "declared" | "network";
}

/** Whether a Post to one Channel fits its Budget at a given time. */
export interface BudgetCheck {
  channelId: ChannelId;
  at: Millis;
  isWithinBudget: boolean;
  /** The earliest time it would fit; equals `at` when it fits. */
  earliestAt: Millis;
  statuses: BudgetStatus[];
}

// ---------- notifications ----------

/** What a Notification is about. */
export const NOTIFICATION_KINDS = ["delivery_failed", "channel_needs_reconnect", "login_expiring", "key_mismatch"] as const;
/** What a Notification is about. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** A message to the user, shown in the dashboard. */
export interface Notification {
  id: NotificationId;
  kind: NotificationKind;
  message: string;
  /** Plain-words next step, e.g. "Reconnect the channel, then press Retry." */
  suggestion: string | null;
  postId: PostId | null;
  deliveryId: DeliveryId | null;
  channelId: ChannelId | null;
  createdAt: Millis;
  readAt: Millis | null;
}
