// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Shared by Meta's Providers (Threads, Instagram, Facebook Pages): Graph calls, error mapping, and the
 * container flow. Containers make never-post-twice checkable: a container reports PUBLISHED once a
 * publish landed, so a publish whose answer was lost is confirmed by asking, never by sending again.
 */
import type { JsonObject } from "../../../shared/domain";
import { ProviderError, type Fetch, type StepContext, type StepResult } from "../../provider";
import { readRetryAfterMs } from "../http";

/** Graph error codes Meta documents as temporary. https://developers.facebook.com/docs/graph-api/guides/error-handling */
const TEMPORARY_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

/** Graph's rate-limit codes. */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

/** Whether Graph refused a call for its rate limits. */
function isRateLimited({ response, data }: GraphAnswer): boolean {
  const error = (data.error && typeof data.error === "object" ? data.error : data) as JsonObject;
  return response.status === 429 || RATE_LIMIT_CODES.has(Number(error.code));
}

/** Maps a failed Graph answer to a ProviderError. */
export function toGraphError(status: number, data: JsonObject, response: Response | null, what: string): ProviderError {
  const error = (data.error && typeof data.error === "object" ? data.error : data) as JsonObject;
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const title = text(error.error_user_title);
  const raw = text(error.message) || text(error.error_message);
  const detail = text(error.error_user_msg) || (title && raw ? `${title}: ${raw}` : raw || title) || `answered ${status}`;
  const code = Number(error.code);
  if (/must be granted|impersonating/i.test(detail) || code === 10 || (code >= 200 && code < 300)) {
    return new ProviderError(`${what}: the app needs more permissions. Reconnect the account to grant them.`, { needsReconnect: true });
  }
  if (code === 190 || code === 102 || status === 401) return new ProviderError(`${what}: the login expired or was revoked. Reconnect the account.`, { needsReconnect: true });
  if (status === 429 || status >= 500 || TEMPORARY_CODES.has(code) || error.is_transient === true) {
    return new ProviderError(`${what}: ${detail}`, { isRetryable: true, retryAfterMs: response ? readRetryAfterMs(response) : null });
  }
  return new ProviderError(`${what}: ${detail}`);
}

/** A Graph call's answer, read whatever the status. */
export interface GraphAnswer {
  response: Response;
  data: JsonObject;
}

/** Sends a Graph call with the login as `access_token` (a query parameter, or a form field on POST). */
export async function sendGraph(fetch: Fetch, url: string, token: string, form?: Record<string, string>): Promise<GraphAnswer> {
  const response = form
    ? await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...form, access_token: token }) })
    : await fetch(`${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`);
  return { response, data: (await response.json().catch(() => ({}))) as JsonObject };
}

/** Sends a Graph call and throws a ProviderError unless it succeeded. */
export async function callGraph(fetch: Fetch, url: string, token: string, what: string, form?: Record<string, string>): Promise<JsonObject> {
  const answer = await sendGraph(fetch, url, token, form);
  if (!answer.response.ok) throw toGraphError(answer.response.status, answer.data, answer.response, what);
  return answer.data;
}

/** An id from a Graph answer; ids can come as numbers. */
export function readGraphId(data: JsonObject): string | null {
  const id = data.id;
  if (typeof id === "string" && id.trim()) return id.trim();
  if (typeof id === "number" && Number.isFinite(id)) return String(Math.trunc(id));
  return null;
}

// ---------- the container flow (Threads, Instagram) ----------

/** How one network runs the container flow. */
export interface ContainerApi {
  /** "Threads", for messages. */
  name: string;
  /** e.g. https://graph.threads.net/v1.0/{user-id}/threads */
  createUrl: string;
  publishUrl: string;
  /** The container's status URL, without access_token. */
  buildStatusUrl(containerId: string): string;
  /** "status" (Threads) or "status_code" (Instagram). */
  statusField: string;
  /** The published post's address; null when it can't be found. */
  findPermalink(postId: string): Promise<string | null>;
}

/** What to create: carousel items first, then the main container. */
export interface ContainerPlan {
  children: Record<string, string>[];
  buildMain(childIds: string[]): Record<string, string>;
}

/** Where an attempt is. */
export interface ContainerState extends JsonObject {
  phase: "start" | "children" | "main";
  childIds: string[];
  containerId: string | null;
  checkCount: number;
  /** Publishes sent whose outcome is still unknown. */
  publishTryCount: number;
}

const START: ContainerState = { phase: "start", childIds: [], containerId: null, checkCount: 0, publishTryCount: 0 };
/** Meta suggests waiting about 30 seconds before publishing: https://developers.facebook.com/docs/threads/posts */
const PUBLISH_DELAY_MS = 30_000;
const CHECK_DELAY_MS = 10_000;
/** 30 minutes of checks at 10 seconds; video takes a while. */
const MAX_CHECK_COUNT = 180;
const MAX_PUBLISH_TRY_COUNT = 3;

/** A container's status: ready to publish, already published, still processing, or failed. */
type ContainerStatus = "finished" | "published" | "processing";

async function readContainerStatus(ctx: StepContext, api: ContainerApi, containerId: string): Promise<ContainerStatus> {
  const data = await callGraph(ctx.fetch, api.buildStatusUrl(containerId), ctx.account.tokens.accessToken, `${api.name} media check`);
  const status = data[api.statusField];
  if (status === "PUBLISHED") return "published";
  if (status === "FINISHED") return "finished";
  // Final: an automatic retry would resume with the same expired container; Retry starts afresh.
  if (status === "EXPIRED") throw new ProviderError(`${api.name} let the upload expire before it was posted. Use Retry to send it again.`);
  if (status === "ERROR") {
    const detail = typeof data.error_message === "string" ? `: ${data.error_message}` : ". Check the file's format and size.";
    throw new ProviderError(`${api.name} couldn't process the media${detail}`);
  }
  return "processing";
}

async function createContainer(ctx: StepContext, api: ContainerApi, body: Record<string, string>): Promise<string> {
  const data = await callGraph(ctx.fetch, api.createUrl, ctx.account.tokens.accessToken, `${api.name} refused the post`, body);
  const id = readGraphId(data);
  if (!id) throw new ProviderError(`${api.name} didn't return a container id.`, { isRetryable: true });
  return id;
}

/** One Step of the flow: create containers, wait for them, publish, and confirm. */
export async function continueContainerPost(ctx: StepContext, api: ContainerApi, plan: ContainerPlan, saved: JsonObject): Promise<StepResult> {
  const state = { ...START, ...saved } as ContainerState;
  const wait = (afterMs: number, next: Partial<ContainerState>): StepResult => ({ kind: "wait", afterMs, state: { ...state, ...next } as ContainerState, spent: {} });
  const keepChecking = (next: Partial<ContainerState> = {}): StepResult => {
    if (state.checkCount >= MAX_CHECK_COUNT) throw new ProviderError(`${api.name} took too long to process the media. Try a smaller file.`, { isRetryable: true });
    return wait(CHECK_DELAY_MS, { ...next, checkCount: state.checkCount + 1 });
  };

  if (state.phase === "start") {
    if (plan.children.length === 0) return wait(PUBLISH_DELAY_MS, { phase: "main", containerId: await createContainer(ctx, api, plan.buildMain([])) });
    const childIds: string[] = [];
    for (const child of plan.children) childIds.push(await createContainer(ctx, api, child));
    return wait(CHECK_DELAY_MS, { phase: "children", childIds });
  }
  if (state.phase === "children") {
    for (const childId of state.childIds) {
      if ((await readContainerStatus(ctx, api, childId)) === "processing") return keepChecking();
    }
    return wait(PUBLISH_DELAY_MS, { phase: "main", containerId: await createContainer(ctx, api, plan.buildMain(state.childIds)), checkCount: 0 });
  }

  const containerId = state.containerId!;
  const status = await readContainerStatus(ctx, api, containerId);
  // An earlier publish landed though its answer was lost; the container id is the only id there is.
  if (status === "published") return { kind: "done", platformPostId: containerId, url: await api.findPermalink(containerId).catch(() => null), spent: {} };
  if (status === "processing") return keepChecking();

  const unconfirmed = (why: string): StepResult => {
    if (state.publishTryCount + 1 >= MAX_PUBLISH_TRY_COUNT) {
      throw new ProviderError(`${api.name} didn't confirm the post (${why}), so it may be posted. Check the profile before you retry, so it isn't posted twice.`);
    }
    // Ask the container again later: PUBLISHED means it landed, FINISHED means publishing again is safe.
    return wait(PUBLISH_DELAY_MS * (state.publishTryCount + 1), { publishTryCount: state.publishTryCount + 1, checkCount: 0 });
  };
  let answer: GraphAnswer;
  try {
    answer = await sendGraph(ctx.fetch, api.publishUrl, ctx.account.tokens.accessToken, { creation_id: containerId });
  } catch (error) {
    return unconfirmed(error instanceof Error ? error.message : "no answer");
  }
  const postId = readGraphId(answer.data);
  if (answer.response.ok && postId) return { kind: "done", platformPostId: postId, url: await api.findPermalink(postId).catch(() => null), spent: {} };
  if (answer.response.ok) return unconfirmed("no post id in the answer");
  const error = toGraphError(answer.response.status, answer.data, answer.response, `${api.name} refused the post`);
  // A rate limit is a refusal: nothing was posted, so a retry is safe. Other temporary failures may have landed.
  if (error.isRetryable && !isRateLimited(answer)) return unconfirmed(error.message);
  throw error;
}

/** Meta's long-lived logins last 60 days; renew in the second half so posting monthly keeps them alive. */
export const META_REFRESH_AHEAD_MS = 30 * 86_400_000;
/** Re-read a network's publishing limit at most this often. */
export const ALLOWANCE_REREAD_MS = 3_600_000;
/**
 * Graph API version (Instagram, Facebook). Versions live about two years; v26.0 shipped 2026-07-29:
 * https://developers.facebook.com/docs/graph-api/changelog/versions
 */
export const GRAPH_VERSION = "v26.0";
