// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The one interface a social network integration implements. Adding a network means writing one
 * module that satisfies `Connector` and adding it to the registry; nothing else changes.
 *
 * A Connector only talks to its network. The scheduler owns everything around it: retries, Budgets,
 * when to refresh logins, the never-post-twice journal, media cleanup and Notifications.
 */
import { z } from "zod";
import type { AccountRecord, BudgetAction, BudgetCost, ErrorTraits, JsonObject, JsonValue, Media, Millis, ConnectorId, Tokens } from "../shared/domain";
import type { ComposerHints, ContentLimits, Field, FieldValues, RateLimit, SetupGuide } from "../shared/connector-data";

/** The saved Connector App values. */
export type AppCredentials = FieldValues;

// ---------- context handed to Connector methods ----------

/** Network calls go through this, so tests can fake them and the scheduler can read rate-limit headers. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** What every Connector method that acts for an Account receives. */
export interface ConnectorContext {
  app: AppCredentials;
  account: AccountRecord;
  fetch: Fetch;
}

/**
 * Sends a call at most once per attempt, for networks with no way to tell whether a post already
 * exists: repeated after a crash, it returns the saved answer, or fails as unconfirmed if the crash came
 * mid-call. Throw a ConnectorError from the call only when the network answered and nothing was posted.
 */
export type RunOnce = <T extends JsonValue>(key: string, call: () => Promise<T>) => Promise<T>;

/** What a publish Step receives on top of `ConnectorContext`. */
export interface StepContext extends ConnectorContext {
  /** Persist a login the network rotated during the Step. */
  saveTokens(tokens: Tokens): Promise<void>;
  now(): Millis;
  runOnce: RunOnce;
}

// ---------- connecting Accounts ----------

/** One account a connect flow found (one login can yield several Pages or channels). */
export interface ConnectedAccount {
  platformUserId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  tokens: Tokens;
  meta: JsonObject;
}

/** Connect through the network's OAuth sign-in. */
export interface OAuthConnect {
  kind: "oauth";
  scopes: string[];
  /** S256 per RFC 7636; "s256_hex" for TikTok, which wants the digest hex-encoded; "none" where PKCE isn't supported. */
  pkce: "s256" | "s256_hex" | "none";
  buildAuthorizeUrl(input: { app: AppCredentials; redirectUri: string; state: string; codeChallenge: string | null }): string;
  exchangeCode(input: {
    app: AppCredentials;
    redirectUri: string;
    code: string;
    codeVerifier: string | null;
    /** Every query parameter of the callback, for networks that return extra values. */
    params: URLSearchParams;
    fetch: Fetch;
  }): Promise<ConnectedAccount[]>;
}

/** Connect by typing credentials (Bluesky handle and app password). */
export interface CredentialsConnect {
  kind: "credentials";
  fields: Field[];
  verifyCredentials(input: { values: FieldValues; fetch: Fetch }): Promise<ConnectedAccount[]>;
}

/** How a Connector connects Accounts. */
export type ConnectMethod = OAuthConnect | CredentialsConnect;

/** How a Connector renews a login. The scheduler decides when; the Connector only knows how. */
export interface TokenRefresh {
  /** How long before `expiresAt` to refresh. */
  refreshAheadMs: Millis;
  /**
   * True for logins that die unless renewed while still valid (Meta's 60-day logins): the cron renews
   * them inside `refreshAheadMs` even with no post due. Others renew just before a Step.
   */
  isRenewedInBackground: boolean;
  /** How long before a login that can't renew dies to warn; default 7 days. Shorter for short logins (YouTube's 7-day Testing logins). */
  expiryWarningMs?: Millis;
  /** False when this login can't be refreshed (LinkedIn without a refresh token); the user is warned 7 days ahead instead. */
  canRefresh(tokens: Tokens): boolean;
  refreshTokens(ctx: ConnectorContext): Promise<Tokens>;
}

/** A limit read live from the network (Instagram, Threads). Read at most once per window. */
export interface RemainingAllowance {
  action: BudgetAction;
  limit: number;
  remainingCount: number;
  resetAt: Millis;
}

// ---------- composing and publishing ----------

/** Facts about a media file that limits and validation need. */
export type MediaFacts = Pick<Media, "id" | "type" | "kind" | "sizeBytes" | "filename" | "durationMs" | "width" | "height">;

/** A Post as a Connector sees it before publishing. */
export interface PostDraft<Options> {
  /** The Post's text, or this Connector's override. */
  text: string;
  media: MediaFacts[];
  options: Options;
}

/** A media file as a publish Step sees it. */
export interface MediaHandle extends MediaFacts {
  /** Signed URL for networks that pull media themselves (Instagram, Threads, Facebook). */
  url: string;
  /** Read the file, or a byte range of it, for networks that need it pushed in chunks. */
  open(range?: { offset: number; length: number }): Promise<ReadableStream<Uint8Array>>;
}

/** What a publish Step receives. */
export interface StepInput<Options> extends Omit<PostDraft<Options>, "media"> {
  media: MediaHandle[];
  /** Files an option points at (YouTube's custom thumbnail), by option key. */
  optionMedia?: Record<string, MediaHandle>;
  /** What the previous Step of this attempt saved; {} on the first Step. */
  state: JsonObject;
  /** 1 on the first Step of this attempt. */
  stepNumber: number;
}

/** The outcome of one Step. `spent` reports Budget use beyond the default one post. */
export type StepResult =
  | { kind: "done"; platformPostId: string; url: string | null; spent: BudgetCost }
  /** More work later: chunked upload, waiting for video processing. `state` goes to the next Step. */
  | { kind: "wait"; afterMs: Millis; state: JsonObject; spent: BudgetCost }
  | ({ kind: "error"; message: string; spent: BudgetCost } & ErrorTraits);

/**
 * Thrown from a Step or a connect flow to report a mapped network error; the scheduler turns it
 * into an error StepResult. Any other thrown error counts as retryable.
 */
export class ConnectorError extends Error implements ErrorTraits {
  readonly isRetryable: boolean;
  readonly needsReconnect: boolean;
  readonly retryAfterMs: Millis | null;

  constructor(message: string, traits: Partial<ErrorTraits> = {}) {
    super(message);
    this.name = "ConnectorError";
    this.isRetryable = traits.isRetryable ?? false;
    this.needsReconnect = traits.needsReconnect ?? false;
    this.retryAfterMs = traits.retryAfterMs ?? null;
  }
}

// ---------- the interface ----------

/** A social network integration. */
export interface Connector<Options extends z.ZodObject = z.ZodObject> {
  id: ConnectorId;
  name: string;
  /** Icon name from the dashboard's icon set. */
  icon: string;
  guide: SetupGuide;
  /** Connector App fields; empty when no developer app is needed (Bluesky). */
  appFields: Field[];
  connect: ConnectMethod;
  /** Omitted when logins never expire (Facebook Page tokens). */
  tokenRefresh?: TokenRefresh;
  content: ContentLimits;
  rateLimits: RateLimit[];
  /**
   * Per-Post options: the one definition that validates Posts on the server, generates the
   * composer's fields and builds the MCP tool inputs. Label fields with `.meta({ title, description })`.
   * A field the network requires the user to choose (TikTok privacy) has no `.default()`: the
   * composer never pre-fills it and a Post without it is rejected.
   */
  options: Options;
  /** Live allowance from the network, when it offers one. */
  readAllowance?(ctx: ConnectorContext): Promise<RemainingAllowance[]>;
  /** Per-Account facts the composer must show before posting (TikTok creator info). */
  loadComposerHints?(ctx: ConnectorContext): Promise<ComposerHints>;
  /** Budget a Post will use; omitted means one post. YouTube adds its quota units. */
  estimateCost?(post: PostDraft<z.output<Options>>): BudgetCost;
  /** Checks the options schema can't express (e.g. Bluesky's byte limit). Returns problems in plain words. */
  validatePost?(post: PostDraft<z.output<Options>>): string[];
  /** Runs one Step. Must be safe to call again with the same state after a crash. */
  publish(ctx: StepContext, input: StepInput<z.output<Options>>): Promise<StepResult>;
}

/** Any Connector, for the registry. */
export type AnyConnector = Connector<z.ZodObject>;

/** Identity function that makes TypeScript infer the options type from the schema. */
export function defineConnector<Options extends z.ZodObject>(connector: Connector<Options>): Connector<Options> {
  return connector;
}

/** The Connector's options as JSON Schema, for the composer's generated fields. */
export function toOptionsJsonSchema(connector: AnyConnector): JsonObject {
  return z.toJSONSchema(connector.options, { io: "input" }) as JsonObject;
}

/** Options that hold the id of an uploaded file, marked `.meta({ "x-media": "image" })` in the schema. */
export function listOptionMediaKeys(connector: AnyConnector): string[] {
  const properties = (toOptionsJsonSchema(connector).properties ?? {}) as Record<string, JsonObject>;
  return Object.entries(properties)
    .filter(([, schema]) => typeof schema["x-media"] === "string")
    .map(([key]) => key);
}
