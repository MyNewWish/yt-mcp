// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * What each MCP tool does: the same services the dashboard's API uses, so a post made by an agent is
 * checked, scheduled and retried exactly like one made in the composer.
 */
import type { NeedsBrowser, PostInput } from "../../shared/api";
import type { AccountId, DeliveryId, MediaId, PostId, ProviderId, Schedule } from "../../shared/domain";
import type { Actor } from "../activity/activity-log";
import { listAccounts, toAccountSummary } from "../accounts/account-store";
import { checkBudgets } from "../api/budget-routes";
import { listProviderSummaries } from "../api/provider-routes";
import type { Env } from "../env";
import { createId } from "../ids";
import { createUploadLink, UPLOAD_LINK_LIFETIME_MS, type UploadGrant } from "../media/media-links";
import { MediaRejectedError } from "../media/media-store";
import { checkStorageRoom } from "../media/storage-limit";
import { createPost, PostRejectedError, updatePost } from "../posts/create-post";
import { deletePost } from "../posts/delete-post";
import { listPostSummaries, readPostDetail } from "../posts/post-store";
import { retryDeliveries } from "../scheduler/retry-deliveries";
import type { McpInput, McpResults, McpToolName } from "./tools";

/** A refusal the agent can act on, returned as a tool error rather than a protocol error. */
export class ToolError extends Error {}

/** Who is calling and where Fanout is reached. */
export interface ToolContext {
  env: Env;
  origin: string;
  /** The allowed email that approved this client. */
  email: string;
  /** Who Activity entries are attributed to: this email through this client. */
  readActor(): Promise<Actor>;
  /** Notes that this call returned an earlier result rather than changing anything, so it records no Activity. */
  markReplayed(): void;
}

/** How long a create_post idempotency key is remembered. */
export const IDEMPOTENCY_KEY_LIFETIME_MS = 86_400_000;

/** Forgets idempotency keys older than a day; run from the cron. */
export async function deleteExpiredIdempotencyKeys(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM mcp_idempotency_keys WHERE created_at <= ?").bind(now - IDEMPOTENCY_KEY_LIFETIME_MS).run();
}

type McpSchedule = McpInput<"create_post">["schedule"];

/** An MCP schedule (ISO text times) as a Schedule (Millis). */
export function toSchedule(schedule: McpSchedule): Schedule {
  return schedule.kind === "at" ? { kind: "at", at: Date.parse(schedule.at) } : schedule;
}

/** Runs a post change, turning refusals into NeedsBrowser (the user must act in the dashboard) or ToolError. */
async function changePost<T>(ctx: ToolContext, change: () => Promise<T>): Promise<T | NeedsBrowser> {
  try {
    return await change();
  } catch (error) {
    if (!(error instanceof PostRejectedError)) throw error;
    if (error.code === "needs_reconnect") return { needsBrowser: true, url: `${ctx.origin}/accounts`, message: error.message };
    if (error.code === "provider_app_missing") return { needsBrowser: true, url: `${ctx.origin}/providers`, message: error.message };
    throw new ToolError(error.field ? `${error.message} (${error.field})` : error.message);
  }
}

/**
 * Creates the Post once per idempotency key: the key is claimed before creating, so a repeat (even
 * a concurrent one) gets the first Post rather than a second.
 */
async function createPostOnce(ctx: ToolContext, input: PostInput, key: string | undefined): Promise<McpResults["create_post"]> {
  if (!key) return changePost(ctx, () => createPost(ctx.env, input, "mcp", ctx.origin));
  const db = ctx.env.DB;
  const now = Date.now();
  await db.prepare("DELETE FROM mcp_idempotency_keys WHERE email = ? AND key = ? AND created_at <= ?").bind(ctx.email, key, now - IDEMPOTENCY_KEY_LIFETIME_MS).run();
  const claim = await db.prepare("INSERT OR IGNORE INTO mcp_idempotency_keys (email, key, post_id, created_at) VALUES (?, ?, NULL, ?)").bind(ctx.email, key, now).run();
  if (claim.meta.changes === 0) {
    const row = await db.prepare("SELECT post_id FROM mcp_idempotency_keys WHERE email = ? AND key = ?").bind(ctx.email, key).first<{ post_id: string | null }>();
    if (!row?.post_id) throw new ToolError("A post with this idempotencyKey is still being created. Call get_post or list_posts in a moment instead of creating it again.");
    const existing = await readPostDetail(ctx.env, row.post_id as PostId, ctx.origin);
    if (!existing) throw new ToolError("The post made with this idempotencyKey was deleted. Use a new key to create it again.");
    ctx.markReplayed();
    return existing;
  }
  try {
    const result = await changePost(ctx, () => createPost(ctx.env, input, "mcp", ctx.origin));
    if ("post" in result) await db.prepare("UPDATE mcp_idempotency_keys SET post_id = ? WHERE email = ? AND key = ?").bind(result.post.id, ctx.email, key).run();
    else await db.prepare("DELETE FROM mcp_idempotency_keys WHERE email = ? AND key = ?").bind(ctx.email, key).run();
    return result;
  } catch (error) {
    // Nothing was created: the key is free for a corrected retry.
    await db.prepare("DELETE FROM mcp_idempotency_keys WHERE email = ? AND key = ?").bind(ctx.email, key).run();
    throw error;
  }
}

async function readPostOrFail(ctx: ToolContext, postId: string) {
  const detail = await readPostDetail(ctx.env, postId as PostId, ctx.origin);
  if (!detail) throw new ToolError("No such post. Use list_posts to find its id.");
  return detail;
}

/** Every tool's implementation, by name. */
export const TOOL_HANDLERS: { [K in McpToolName]: (ctx: ToolContext, input: McpInput<K>) => Promise<McpResults[K]> } = {
  async list_providers(ctx) {
    // An agent can't follow a path: give it the full dashboard URL.
    return (await listProviderSummaries(ctx.env)).map((p) => ({ ...p, setupUrl: `${ctx.origin}${p.setupUrl}` }));
  },
  async list_accounts(ctx, input) {
    const now = Date.now();
    const accounts = (await listAccounts(ctx.env.DB)).filter((a) => !input.providerId || a.providerId === input.providerId);
    return Promise.all(accounts.map((a) => toAccountSummary(ctx.env.DB, a, now)));
  },
  async get_limits(ctx, input) {
    const accountIds = (input.accountIds as AccountId[] | undefined) ?? (await listAccounts(ctx.env.DB)).map((a) => a.id);
    const at = input.at ? Math.max(Date.parse(input.at), Date.now()) : Date.now();
    const checks = await checkBudgets(ctx.env, accountIds, at);
    if (!checks) throw new ToolError("One of those accounts no longer exists. Use list_accounts for current ids.");
    return checks;
  },
  async create_media_upload(ctx, input) {
    try {
      await checkStorageRoom(ctx.env, input.sizeBytes);
    } catch (error) {
      if (error instanceof MediaRejectedError) throw new ToolError(error.message);
      throw error;
    }
    const actor = await ctx.readActor();
    const grant: UploadGrant = {
      mediaId: createId<MediaId>("med"),
      type: input.contentType,
      sizeBytes: input.sizeBytes,
      filename: input.filename,
      expiresAt: Date.now() + UPLOAD_LINK_LIFETIME_MS,
      email: actor.email,
      clientId: actor.clientId ?? "",
      clientName: actor.clientName ?? "",
    };
    return {
      mediaId: grant.mediaId,
      uploadUrl: await createUploadLink(ctx.env.ENCRYPTION_KEY, ctx.origin, grant),
      method: "PUT",
      headers: { "content-type": input.contentType, "content-length": String(input.sizeBytes) },
      expiresAt: grant.expiresAt,
    };
  },
  async create_post(ctx, input) {
    const post: PostInput = {
      text: input.text,
      textByProvider: input.textByProvider as PostInput["textByProvider"],
      accountIds: input.accountIds as AccountId[],
      mediaIds: input.mediaIds as MediaId[] | undefined,
      optionsByProvider: input.optionsByProvider as PostInput["optionsByProvider"],
      schedule: toSchedule(input.schedule),
    };
    return createPostOnce(ctx, post, input.idempotencyKey);
  },
  async update_post(ctx, input) {
    const { postId, schedule, ...fields } = input;
    const patch: Partial<PostInput> = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (schedule) patch.schedule = toSchedule(schedule);
    return changePost(ctx, () => updatePost(ctx.env, postId as PostId, patch, ctx.origin));
  },
  async get_post(ctx, input) {
    return readPostOrFail(ctx, input.postId);
  },
  async list_posts(ctx, input) {
    return listPostSummaries(ctx.env, { ...input, accountId: input.accountId as AccountId | undefined, providerId: input.providerId as ProviderId | undefined }, ctx.origin);
  },
  async delete_post(ctx, input) {
    if (!(await deletePost(ctx.env, input.postId as PostId))) throw new ToolError("No such post. Use list_posts to find its id.");
    return { deletedPostId: input.postId as PostId };
  },
  async retry_delivery(ctx, input) {
    return changePost(ctx, () => retryDeliveries(ctx.env, input.postId as PostId, input.deliveryId ? [input.deliveryId as DeliveryId] : undefined, ctx.origin));
  },
};
