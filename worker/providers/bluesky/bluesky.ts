// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Bluesky (AT Protocol). No developer app: an Account connects with its handle and an app password,
 * which is stored encrypted so an expired session can log in again without the user.
 * Docs: https://docs.bsky.app
 */
import { z } from "zod";
import type { AccountRecord, JsonObject, Tokens } from "../../../shared/domain";
import { defineProvider, ProviderError, type Fetch, type MediaHandle, type StepContext, type StepResult } from "../../provider";
import { fetchJson, readRetryAfterMs, readString, type JsonAnswer } from "../http";
import { countText } from "../../../shared/count-text";
import { buildFacets } from "./rich-text";

const DEFAULT_SERVICE_URL = "https://bsky.social";
const VIDEO_SERVICE_URL = "https://video.bsky.app";
const POST_COLLECTION = "app.bsky.feed.post";
/** app.bsky.feed.post text: 300 graphemes and 3,000 UTF-8 bytes. https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/post.json */
const MAX_GRAPHEMES = 300;
const MAX_TEXT_BYTES = 3000;
/** app.bsky.embed.images: at most 4 images of 1,000,000 bytes each in the lexicon; the PDS accepts 2 MB. https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/embed/images.json */
const MAX_IMAGE_BYTES = 2_000_000;
/** Renew the session when it has less than this left. */
const SESSION_RENEW_AHEAD_MS = 2 * 60_000;
/** The video service keeps this token while it processes, so it must outlive processing. https://docs.bsky.app/docs/tutorials/video */
const SERVICE_AUTH_TTL_SECONDS = 30 * 60;
const VIDEO_POLL_MS = 3000;
const MAX_VIDEO_POLL_COUNT = 100;
/** createRecord attempts whose outcome couldn't be confirmed, before giving up. */
const MAX_CREATE_TRY_COUNT = 3;
const VERIFY_DELAY_MS = 15_000;

/** The PDS said the session token is dead: log in again and retry once. */
class SessionExpiredError extends ProviderError {}

/** Maps a failed XRPC answer to a ProviderError. */
function toProviderError({ response, data }: JsonAnswer, what: string): ProviderError {
  const code = readString(data, "error") ?? "";
  const detail = readString(data, "message") || code || `HTTP ${response.status}`;
  const message = `${what}: ${detail}`;
  if (code === "ExpiredToken" || code === "InvalidToken") return new SessionExpiredError(message, { isRetryable: true });
  if (response.status === 401 || code === "AuthenticationRequired" || code === "AccountTakedown") {
    return new ProviderError(message, { needsReconnect: true });
  }
  if (response.status === 429 || response.status >= 500) {
    return new ProviderError(message, { isRetryable: true, retryAfterMs: readRetryAfterMs(response) });
  }
  return new ProviderError(message);
}

/** When a JWT expires, from its payload; null when it can't be read. */
function readJwtExpiry(jwt: string): number | null {
  try {
    const payload = JSON.parse(atob((jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** The PDS base URL, or a clear error when it isn't an https origin. */
function normalizeServiceUrl(value: string | null | undefined): string {
  const url = (value ?? "").trim().replace(/\/+$/, "");
  if (!url) return DEFAULT_SERVICE_URL;
  if (!/^https:\/\/[^\s/]+$/i.test(url)) throw new ProviderError("The PDS URL must look like https://bsky.social");
  return url;
}

function createBearerHeader(jwt: string): { authorization: string } {
  return { authorization: `Bearer ${jwt}` };
}

interface LoginAnswer {
  accessJwt: string;
  refreshJwt: string;
  did: string;
  handle: string;
}

async function createSession(fetch: Fetch, serviceUrl: string, identifier: string, password: string): Promise<LoginAnswer> {
  const answer = await fetchJson(fetch, `${serviceUrl}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  if (!answer.response.ok) {
    if (answer.data.error === "AuthFactorTokenRequired") {
      throw new ProviderError("This account needs an email code to sign in. Create an app password in Bluesky settings and use that instead.");
    }
    if (answer.response.status === 400 || answer.response.status === 401) {
      throw new ProviderError(`Bluesky rejected the handle or app password: ${readString(answer.data, "message") ?? answer.response.status}`, {
        needsReconnect: true,
      });
    }
    throw toProviderError(answer, "Bluesky login failed");
  }
  return answer.data as unknown as LoginAnswer;
}

function toTokens(session: Pick<LoginAnswer, "accessJwt" | "refreshJwt">, secret: string | null): Tokens {
  // expiresAt stays null: publish renews the short-lived session itself, so the cron never needs to.
  return { accessToken: session.accessJwt, refreshToken: session.refreshJwt, expiresAt: null, refreshExpiresAt: null, secret };
}

const readServiceUrl = (account: AccountRecord) => normalizeServiceUrl(typeof account.meta.service === "string" ? account.meta.service : null);
const readIdentifier = (account: AccountRecord) =>
  (typeof account.meta.identifier === "string" ? account.meta.identifier : null) ?? account.username ?? account.platformUserId;

/** New tokens: refreshSession first, then a fresh login with the stored app password. */
async function renewTokens(fetch: Fetch, account: AccountRecord): Promise<Tokens> {
  const serviceUrl = readServiceUrl(account);
  const { tokens } = account;
  if (tokens.refreshToken) {
    const answer = await fetchJson(fetch, `${serviceUrl}/xrpc/com.atproto.server.refreshSession`, { method: "POST", headers: createBearerHeader(tokens.refreshToken) });
    if (answer.response.ok && typeof answer.data.accessJwt === "string") {
      return toTokens(answer.data as unknown as LoginAnswer, tokens.secret);
    }
  }
  if (!tokens.secret) throw new ProviderError("The Bluesky session expired and no app password is stored. Reconnect the account.", { needsReconnect: true });
  return toTokens(await createSession(fetch, serviceUrl, readIdentifier(account), tokens.secret), tokens.secret);
}

interface ActiveSession {
  jwt: string;
  did: string;
  serviceUrl: string;
}

/**
 * A usable session, renewing (and saving) it when it is about to expire or `shouldForce`. Renewal
 * refreshes first and logs in again only when that fails: logins have a small daily allowance.
 */
async function ensureSession(ctx: StepContext, shouldForce: boolean): Promise<ActiveSession> {
  let tokens = ctx.account.tokens;
  const expiresAt = readJwtExpiry(tokens.accessToken);
  if (shouldForce || !expiresAt || expiresAt - ctx.now() < SESSION_RENEW_AHEAD_MS) {
    tokens = await renewTokens(ctx.fetch, ctx.account);
    ctx.account.tokens = tokens;
    await ctx.saveTokens(tokens);
  }
  return { jwt: tokens.accessToken, did: ctx.account.platformUserId, serviceUrl: readServiceUrl(ctx.account) };
}

// ---------- media ----------

async function uploadImage(ctx: StepContext, session: ActiveSession, media: MediaHandle, position: number): Promise<unknown> {
  if (media.sizeBytes > MAX_IMAGE_BYTES) {
    throw new ProviderError(
      `Image ${position} is ${(media.sizeBytes / 1000).toFixed(0)} KB; Bluesky accepts at most 2 MB per image. Resize or compress it and try again.`,
    );
  }
  const answer = await fetchJson(ctx.fetch, `${session.serviceUrl}/xrpc/com.atproto.repo.uploadBlob`, {
    method: "POST",
    headers: { ...createBearerHeader(session.jwt), "content-type": media.type, "content-length": String(media.sizeBytes) },
    body: await media.open(),
    duplex: "half",
  } as RequestInit);
  if (!answer.response.ok) throw toProviderError(answer, `Bluesky rejected image ${position}`);
  if (!answer.data.blob) throw new ProviderError(`Bluesky didn't return image ${position}.`, { isRetryable: true });
  return answer.data.blob;
}

/** The DID of the account's own PDS, which the video service needs as the audience of its token. */
async function findPdsServiceDid(fetch: Fetch, did: string): Promise<{ did: string } | null> {
  const documentUrl = /^did:plc:[a-z2-7]+$/.test(did)
    ? `https://plc.directory/${did}`
    : did.startsWith("did:web:")
      ? `https://${did.slice("did:web:".length).replace(/:/g, "%3A")}/.well-known/did.json`
      : null;
  if (!documentUrl) return null;
  const { response, data } = await fetchJson(fetch, documentUrl);
  if (!response.ok) return null;
  const services = (data.service ?? []) as { id?: string; type?: string; serviceEndpoint?: string }[];
  const pds = services.find((s) => s.type === "AtprotoPersonalDataServer" && s.id?.endsWith("#atproto_pds"));
  if (!pds?.serviceEndpoint?.startsWith("https://")) return null;
  return { did: `did:web:${new URL(pds.serviceEndpoint).hostname}` };
}

const VIDEO_ERROR_MESSAGE_BY_CODE: Record<string, string> = {
  unconfirmed_email: "Bluesky requires a confirmed email to upload videos. Verify it at bsky.app/settings.",
  video_too_large: "The video is larger than Bluesky allows. Use a smaller video.",
  invalid_format: "Bluesky doesn't support this video format. Use MP4 or MOV.",
  processing_failed: "Bluesky couldn't process the video. Try a different or shorter video.",
};

/** Starts the video upload (one streamed request); returns the job to poll, or the blob if already processed. */
async function startVideo(ctx: StepContext, session: ActiveSession, media: MediaHandle): Promise<{ jobId: string | null; blob: unknown }> {
  const pds = await findPdsServiceDid(ctx.fetch, session.did);
  if (!pds) throw new ProviderError("Couldn't find your Bluesky account's server for the video upload.", { isRetryable: true });
  const query = new URLSearchParams({ aud: pds.did, lxm: "com.atproto.repo.uploadBlob", exp: String(Math.floor(ctx.now() / 1000) + SERVICE_AUTH_TTL_SECONDS) });
  const auth = await fetchJson(ctx.fetch, `${session.serviceUrl}/xrpc/com.atproto.server.getServiceAuth?${query}`, { headers: createBearerHeader(session.jwt) });
  const serviceToken = readString(auth.data, "token");
  if (!auth.response.ok || !serviceToken) throw toProviderError(auth, "Bluesky video sign-in failed");

  const answer = await fetchJson(
    ctx.fetch,
    `${VIDEO_SERVICE_URL}/xrpc/app.bsky.video.uploadVideo?did=${encodeURIComponent(session.did)}&name=${encodeURIComponent(media.filename || "video.mp4")}`,
    {
      method: "POST",
      headers: { ...createBearerHeader(serviceToken), "content-type": media.type, "content-length": String(media.sizeBytes) },
      body: await media.open(),
      duplex: "half",
    } as RequestInit,
  );
  const status = (answer.data.jobStatus ?? answer.data) as JsonObject;
  // A 409 already_exists still carries the job (and the blob once processed).
  if (!answer.response.ok && answer.data.error !== "already_exists" && !status.blob) {
    const code = readString(answer.data, "error") ?? "";
    throw new ProviderError(VIDEO_ERROR_MESSAGE_BY_CODE[code] ?? `Bluesky video upload failed: ${readString(answer.data, "message") ?? (code || answer.response.status)}`, {
      isRetryable: answer.response.status === 429 || answer.response.status >= 500,
      retryAfterMs: readRetryAfterMs(answer.response),
    });
  }
  const jobId = readString(status, "jobId") ?? readString(answer.data, "jobId");
  if (!jobId && !status.blob) throw new ProviderError("Bluesky didn't return a video job.", { isRetryable: true });
  return { jobId, blob: status.blob ?? null };
}

/** One poll of the public job status endpoint. */
async function pollVideo(fetch: Fetch, jobId: string): Promise<{ isDone: true; blob: unknown } | { isDone: false }> {
  const { response, data } = await fetchJson(fetch, `${VIDEO_SERVICE_URL}/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`);
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500) return { isDone: false };
    throw new ProviderError(`Bluesky video status check failed: ${readString(data, "message") ?? response.status}`);
  }
  const job = (data.jobStatus ?? data) as JsonObject;
  if (job.blob) return { isDone: true, blob: job.blob };
  if (job.state === "JOB_STATE_FAILED" || job.error) {
    const code = readString(job, "error") ?? "";
    throw new ProviderError(VIDEO_ERROR_MESSAGE_BY_CODE[code] ?? `Bluesky video processing failed: ${readString(job, "message") ?? (code || "unknown error")}`);
  }
  return { isDone: false };
}

// ---------- creating the post exactly once ----------

const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

/**
 * A record key in atproto TID syntax. Choosing the key ourselves makes createRecord idempotent: a repo
 * holds one record per key, so a re-sent create can never make a second post.
 */
function createTid(at: number): string {
  const [subMs = 0, clock = 0] = crypto.getRandomValues(new Uint16Array(2));
  const micros = (BigInt(Math.floor(at)) * 1000n + BigInt(subMs % 1000)) & ((1n << 53n) - 1n);
  let value = (micros << 10n) | BigInt(clock & 0x3ff);
  let tid = "";
  for (let i = 0; i < 13; i++) {
    tid = TID_ALPHABET[Number(value & 31n)] + tid;
    value >>= 5n;
  }
  return tid;
}

/** A create whose outcome isn't confirmed yet; kept in the Step state so a retry sends the same key. */
interface PendingPost {
  rkey: string;
  record: JsonObject;
  tryCount: number;
}

/** One createRecord: the post's URI, or null when the outcome is unknown (5xx, network error). */
async function sendCreate(ctx: StepContext, session: ActiveSession, pending: PendingPost): Promise<string | null> {
  let answer: JsonAnswer;
  try {
    answer = await fetchJson(ctx.fetch, `${session.serviceUrl}/xrpc/com.atproto.repo.createRecord`, {
      method: "POST",
      headers: { ...createBearerHeader(session.jwt), "content-type": "application/json" },
      body: JSON.stringify({ repo: session.did, collection: POST_COLLECTION, rkey: pending.rkey, record: pending.record }),
    });
  } catch {
    return null;
  }
  const uri = readString(answer.data, "uri");
  if (answer.response.ok && uri) return uri;
  if (answer.response.ok || answer.response.status >= 500) return null;
  throw toProviderError(answer, "Bluesky refused the post");
}

/** Whether a post exists, as far as the PDS can tell us. */
type PostLookup = { kind: "found"; uri: string } | { kind: "missing" } | { kind: "unknown" };

async function findPost(ctx: StepContext, session: ActiveSession, rkey: string): Promise<PostLookup> {
  const query = new URLSearchParams({ repo: session.did, collection: POST_COLLECTION, rkey });
  try {
    const { response, data } = await fetchJson(ctx.fetch, `${session.serviceUrl}/xrpc/com.atproto.repo.getRecord?${query}`);
    if (response.ok && typeof data.uri === "string") return { kind: "found", uri: data.uri };
    if (data.error === "RecordNotFound") return { kind: "missing" };
  } catch {
    // A network failure: unknown.
  }
  return { kind: "unknown" };
}

/**
 * Creates the post once. The record and its key were saved by an earlier Step, so a repeated Step
 * (after a crash) sends the same key; it always checks for the record first, and an unknown outcome
 * waits and checks again rather than sending again.
 */
async function createPostOnce(ctx: StepContext, session: ActiveSession, pending: PendingPost): Promise<StepResult> {
  const done = (uri: string): StepResult => {
    const rkey = uri.split("/").pop();
    const profile = ctx.account.username || session.did;
    return { kind: "done", platformPostId: uri, url: rkey ? `https://bsky.app/profile/${profile}/post/${rkey}` : null, spent: {} };
  };
  const existing = await findPost(ctx, session, pending.rkey);
  if (existing.kind === "found") return done(existing.uri);
  if (existing.kind === "missing") {
    let uri: string | null;
    try {
      uri = await sendCreate(ctx, session, pending);
    } catch (error) {
      // A refused send may mean an earlier one landed meanwhile.
      if (!(error instanceof SessionExpiredError)) {
        const again = await findPost(ctx, session, pending.rkey);
        if (again.kind === "found") return done(again.uri);
      }
      throw error;
    }
    if (uri) return done(uri);
  }
  const tryCount = pending.tryCount + 1;
  if (tryCount >= MAX_CREATE_TRY_COUNT) {
    throw new ProviderError("Bluesky didn't confirm whether the post was created. Check your profile before retrying, so it isn't posted twice.");
  }
  return { kind: "wait", afterMs: VERIFY_DELAY_MS * tryCount, state: { post: { ...pending, tryCount } as unknown as JsonObject }, spent: {} };
}

// ---------- the Step ----------

async function runPublishStep(ctx: StepContext, input: { text: string; media: MediaHandle[]; state: JsonObject }, shouldForceSession: boolean): Promise<StepResult> {
  const session = await ensureSession(ctx, shouldForceSession);
  const pending = input.state.post as PendingPost | undefined;
  if (pending) return createPostOnce(ctx, session, pending);
  const wait = (state: JsonObject): StepResult => ({ kind: "wait", afterMs: VIDEO_POLL_MS, state, spent: {} });

  const images = input.media.filter((m) => m.kind === "image");
  const video = input.media.find((m) => m.kind === "video");
  let embed: JsonObject | undefined;
  if (video) {
    const jobId = typeof input.state.jobId === "string" ? input.state.jobId : null;
    let blob: unknown;
    if (!jobId) {
      const job = await startVideo(ctx, session, video);
      if (!job.blob) return wait({ jobId: job.jobId, pollCount: 0 });
      blob = job.blob;
    } else {
      const polled = await pollVideo(ctx.fetch, jobId);
      if (!polled.isDone) {
        const pollCount = (typeof input.state.pollCount === "number" ? input.state.pollCount : 0) + 1;
        if (pollCount > MAX_VIDEO_POLL_COUNT) throw new ProviderError("Bluesky took too long to process the video. Try a shorter or smaller video.", { isRetryable: true });
        return wait({ jobId, pollCount });
      }
      blob = polled.blob;
    }
    embed = { $type: "app.bsky.embed.video", video: blob as JsonObject, alt: "" };
  } else if (images.length > 0) {
    const uploaded: JsonObject[] = [];
    for (const [index, image] of images.entries()) uploaded.push({ alt: "", image: (await uploadImage(ctx, session, image, index + 1)) as JsonObject });
    embed = { $type: "app.bsky.embed.images", images: uploaded };
  }

  const facets = await buildFacets(input.text, async (handle) => {
    const { response, data } = await fetchJson(ctx.fetch, `${session.serviceUrl}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`);
    return response.ok ? readString(data, "did") : null;
  });
  const record: JsonObject = { $type: POST_COLLECTION, text: input.text, createdAt: new Date(ctx.now()).toISOString() };
  if (facets.length > 0) record.facets = facets as unknown as JsonObject[];
  if (embed) record.embed = embed;
  // Save the record and its key before sending, so a repeated Step can never pick a new key.
  const newPost: PendingPost = { rkey: createTid(ctx.now()), record, tryCount: 0 };
  return { kind: "wait", afterMs: 0, state: { post: newPost as unknown as JsonObject }, spent: {} };
}

/** The Bluesky Provider. */
export const blueskyProvider = defineProvider({
  id: "bluesky",
  name: "Bluesky",
  icon: "bluesky",
  guide: {
    summary: "No developer app needed: connect with your handle and an app password.",
    docsUrl: "https://docs.bsky.app",
    estimatedMinutes: 2,
    steps: [
      {
        title: "Create an app password",
        body: "In Bluesky, open **Settings › Privacy and security › App passwords** and click **Add App Password**. Name it **Fanout**. Never use your main password.",
        link: { label: "Open app passwords", url: "https://bsky.app/settings/app-passwords" },
      },
    ],
    testModeNotes: [],
  },
  appFields: [],
  connect: {
    kind: "credentials",
    fields: [
      { key: "identifier", label: "Handle or email", placeholder: "you.bsky.social" },
      { key: "appPassword", label: "App password", isSecret: true, placeholder: "xxxx-xxxx-xxxx-xxxx", help: "From Settings › App passwords. Never your main password." },
      { key: "service", label: "PDS URL", isOptional: true, placeholder: "https://bsky.social", help: "Only if your account isn't on bsky.social.", pattern: "^https://[^\\s/]+/?$" },
    ],
    async verifyCredentials({ values, fetch }) {
      const identifier = (values.identifier ?? "").trim().replace(/^@/, "");
      const appPassword = (values.appPassword ?? "").trim();
      if (!identifier || !appPassword) throw new ProviderError("Enter your handle and an app password.");
      const serviceUrl = normalizeServiceUrl(values.service);
      const session = await createSession(fetch, serviceUrl, identifier, appPassword).catch((error: unknown) => {
        // While connecting, a refused login means the typed values are wrong, not that an Account needs reconnecting.
        throw error instanceof ProviderError && error.needsReconnect ? new ProviderError(error.message) : error;
      });
      const profile = await fetchJson(fetch, `${serviceUrl}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(session.did)}`, { headers: createBearerHeader(session.accessJwt) });
      return [
        {
          platformUserId: session.did,
          username: session.handle,
          displayName: readString(profile.data, "displayName") || session.handle,
          avatarUrl: readString(profile.data, "avatar"),
          tokens: toTokens(session, appPassword),
          meta: { service: serviceUrl, identifier },
        },
      ];
    },
  },
  content: {
    maxChars: MAX_GRAPHEMES,
    charCount: "graphemes",
    needsMedia: false,
    images: { maxCount: 4, types: ["image/jpeg", "image/png", "image/gif", "image/webp"], maxBytes: MAX_IMAGE_BYTES },
    // https://docs.bsky.app/docs/tutorials/video: up to 100 MB and 3 minutes.
    videos: { maxCount: 1, types: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 100_000_000, maxDurationMs: 180_000 },
    allowsMixedMedia: false,
  },
  rateLimits: [
    // createRecord costs 3 of 5,000 write points an hour and 35,000 a day.
    { scope: "account", action: "post", limit: 1666, windowMs: 3_600_000, window: { kind: "rolling" }, source: "https://docs.bsky.app/docs/advanced-guides/rate-limits" },
    { scope: "account", action: "post", limit: 11_666, windowMs: 86_400_000, window: { kind: "rolling" }, source: "https://docs.bsky.app/docs/advanced-guides/rate-limits" },
  ],
  options: z.object({}),
  validatePost(post) {
    const bytes = countText(post.text, "utf8_bytes");
    const problems: string[] = [];
    if (countText(post.text, "graphemes") > MAX_GRAPHEMES) problems.push(`Bluesky posts are limited to ${MAX_GRAPHEMES} characters.`);
    if (bytes > MAX_TEXT_BYTES) problems.push(`This post is ${bytes} bytes; Bluesky allows ${MAX_TEXT_BYTES}. Shorten it (emoji take several bytes each).`);
    return problems;
  },
  async publish(ctx, input) {
    try {
      return await runPublishStep(ctx, input, false);
    } catch (error) {
      if (!(error instanceof SessionExpiredError)) throw error;
      return await runPublishStep(ctx, input, true);
    }
  },
});
