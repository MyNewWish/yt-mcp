// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Checks and saves Posts: new ones, and edits to drafts and scheduled ones. The dashboard and MCP
 * both use it. A draft may be unfinished; anything that will publish is checked against every chosen
 * Channel's Connector.
 */
import type { ApiErrorCode, PostDetail, PostInput } from "../../shared/api";
import { findMediaProblems } from "../../shared/check-media";
import { countText } from "../../shared/count-text";
import type { ChannelId, DeliveryId, JsonObject, MediaId, PostId, ConnectorId, Schedule } from "../../shared/domain";
import { findChannel } from "../channels/channel-store";
import type { Env } from "../env";
import { createId } from "../ids";
import { copyMedia, listMediaRows, toMediaFacts } from "../media/media-store";
import { listOptionMediaKeys, type AnyConnector } from "../connector";
import { findConnector } from "../connectors/registry";
import { armDelivery, cancelDelivery } from "../scheduler/delivery-alarm";
import { addPostEvent, listDeliveryIds, readPostDetail } from "./post-store";

/** Where a Post was written. */
export const POST_SOURCES = ["web", "mcp"] as const;
/** Where a Post was written. */
export type PostSource = (typeof POST_SOURCES)[number];

/** The most media files one Post may carry; no network takes more. */
const MAX_MEDIA_COUNT = 20;
/** The most Channels one Post may go to. */
const MAX_CHANNEL_COUNT = 50;
/** No network takes more text than this; a guard against huge bodies. */
const MAX_TEXT_LENGTH = 100_000;
/** A scheduled time this far in the past still counts as "now" (clock skew, slow typing). */
const PAST_GRACE_MS = 60_000;
/** The furthest ahead a Post may be scheduled. */
const MAX_SCHEDULE_AHEAD_MS = 366 * 86_400_000;

/** Why a Post was refused, in the API's terms. */
export class PostRejectedError extends Error {
  constructor(
    readonly code: Extract<ApiErrorCode, "validation" | "needs_reconnect" | "connector_app_missing" | "conflict" | "not_found" | "media_deleted">,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

/** A checked Post, ready to save. */
interface CheckedPost {
  text: string;
  textByConnector: Partial<Record<ConnectorId, string>>;
  optionsByConnector: Partial<Record<ConnectorId, JsonObject>>;
  mediaIds: MediaId[];
  /** Files options point at (YouTube's thumbnail): attached to the Post, not posted as its media. */
  optionMediaIds: MediaId[];
  targets: { channelId: ChannelId; connector: AnyConnector }[];
  schedule: Schedule;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkSchedule(value: unknown, now: number): Schedule {
  if (!isPlainObject(value)) throw new PostRejectedError("validation", "Say when to post: now, at a time, or as a draft.", "schedule");
  if (value.kind === "now" || value.kind === "draft") return { kind: value.kind };
  if (value.kind !== "at" || typeof value.at !== "number" || !Number.isFinite(value.at)) {
    throw new PostRejectedError("validation", "Say when to post: now, at a time, or as a draft.", "schedule");
  }
  if (value.at < now - PAST_GRACE_MS) throw new PostRejectedError("validation", "That time has passed. Pick a time in the future, or post now.", "schedule");
  if (value.at > now + MAX_SCHEDULE_AHEAD_MS) throw new PostRejectedError("validation", "Posts can be scheduled up to a year ahead.", "schedule");
  return { kind: "at", at: Math.max(value.at, now) };
}

/** The chosen media, checked to exist, still be stored, and not belong to another Post. */
async function checkMedia(env: Env, value: unknown, postId: PostId | null) {
  const ids = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : [];
  if (ids.length > MAX_MEDIA_COUNT) throw new PostRejectedError("validation", `Attach at most ${MAX_MEDIA_COUNT} files.`, "mediaIds");
  const rows = await listMediaRows(env.DB, ids);
  if (rows.length !== ids.length) throw new PostRejectedError("validation", "One of the attached files no longer exists. Remove it and upload it again.", "mediaIds");
  for (const row of rows) {
    if (row.deleted_at !== null) throw new PostRejectedError("media_deleted", `${row.filename} was deleted after it was posted. Upload it again.`, "mediaIds");
    if (row.post_id !== null && row.post_id !== postId) throw new PostRejectedError("validation", `${row.filename} is already attached to another post. Upload it again for this one.`, "mediaIds");
  }
  return rows.map(toMediaFacts);
}

/** A file an option points at, checked to be an image that's stored and not another Post's. */
async function checkOptionMedia(env: Env, id: unknown, postId: PostId | null, field: string): Promise<MediaId> {
  const [row] = typeof id === "string" ? await listMediaRows(env.DB, [id]) : [];
  if (!row || row.deleted_at !== null) throw new PostRejectedError("validation", "That image is no longer in yt-mcp. Choose it again.", field);
  if (row.post_id !== null && row.post_id !== postId) throw new PostRejectedError("validation", `${row.filename} is already attached to another post. Upload it again for this one.`, field);
  if (!row.type.startsWith("image/")) throw new PostRejectedError("validation", `${row.filename} isn't an image.`, field);
  return row.id as MediaId;
}

/** Checks a Post against every chosen Channel's Connector. Throws PostRejectedError. */
async function checkPostInput(env: Env, input: PostInput, now: number, postId: PostId | null): Promise<CheckedPost> {
  if (!isPlainObject(input)) throw new PostRejectedError("validation", "Send the post as a JSON object.");
  const schedule = checkSchedule(input.schedule, now);
  const isDraft = schedule.kind === "draft";
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text.length > MAX_TEXT_LENGTH) throw new PostRejectedError("validation", "That text is far too long for any network.", "text");
  const media = await checkMedia(env, input.mediaIds, postId);
  if (!text && media.length === 0 && !isDraft) throw new PostRejectedError("validation", "Write something or attach a file to post.", "text");

  const channelIds = Array.isArray(input.channelIds) ? [...new Set(input.channelIds.filter((id): id is ChannelId => typeof id === "string"))] : [];
  if (channelIds.length === 0 && !isDraft) throw new PostRejectedError("validation", "Choose at least one channel.", "channelIds");
  if (channelIds.length > MAX_CHANNEL_COUNT) throw new PostRejectedError("validation", `Choose at most ${MAX_CHANNEL_COUNT} channels.`, "channelIds");

  const textByConnector = isPlainObject(input.textByConnector) ? (input.textByConnector as Partial<Record<ConnectorId, string>>) : {};
  const rawOptions = isPlainObject(input.optionsByConnector) ? input.optionsByConnector : {};
  const optionsByConnector: Partial<Record<ConnectorId, JsonObject>> = {};
  const targets: CheckedPost["targets"] = [];
  const checkedConnectors = new Set<ConnectorId>();
  const optionMediaIds: MediaId[] = [];
  const collectOptionMedia = async (connector: AnyConnector) => {
    for (const key of listOptionMediaKeys(connector)) {
      const id = optionsByConnector[connector.id]?.[key];
      if (id !== undefined) optionMediaIds.push(await checkOptionMedia(env, id, postId, `optionsByConnector.${connector.id}.${key}`));
    }
  };

  for (const channelId of channelIds) {
    const channel = await findChannel(env.DB, channelId);
    const connector = channel ? findConnector(channel.connectorId) : null;
    if (!channel || !connector) throw new PostRejectedError("validation", "One of the chosen channels no longer exists. Reload and choose again.", "channelIds");
    if (channel.status === "needs_reconnect" && !isDraft) {
      throw new PostRejectedError("needs_reconnect", `Reconnect ${connector.name} · ${channel.label} before posting to it.`, "channelIds");
    }
    targets.push({ channelId, connector });
    if (checkedConnectors.has(connector.id)) continue;
    checkedConnectors.add(connector.id);

    const parsed = connector.options.safeParse(rawOptions[connector.id] ?? {});
    if (!parsed.success) {
      if (isDraft) {
        // A draft keeps what was typed; it is checked when it is scheduled.
        if (isPlainObject(rawOptions[connector.id])) optionsByConnector[connector.id] = rawOptions[connector.id] as JsonObject;
        await collectOptionMedia(connector);
        continue;
      }
      const issue = parsed.error.issues[0];
      throw new PostRejectedError("validation", `${connector.name}: ${issue?.message ?? "these options aren't valid."}`, `optionsByConnector.${connector.id}.${issue?.path.join(".") ?? ""}`);
    }
    optionsByConnector[connector.id] = parsed.data as JsonObject;
    await collectOptionMedia(connector);
    if (isDraft) continue;

    const connectorText = textByConnector[connector.id]?.trim() || text;
    const length = countText(connectorText, connector.content.charCount);
    const textField = textByConnector[connector.id] ? `textByConnector.${connector.id}` : "text";
    if (length > connector.content.maxChars) {
      throw new PostRejectedError("validation", `${connector.name} allows ${connector.content.maxChars.toLocaleString("en")} characters; this is ${length.toLocaleString("en")}.`, textField);
    }
    const mediaProblem = findMediaProblems(connector.name, connector.content, media)[0];
    if (mediaProblem) throw new PostRejectedError("validation", mediaProblem, "mediaIds");
    const problem = connector.validatePost?.({ text: connectorText, media, options: parsed.data })[0];
    if (problem) throw new PostRejectedError("validation", problem.startsWith(connector.name) ? problem : `${connector.name}: ${problem}`, textField);
  }
  return { text, textByConnector, optionsByConnector, mediaIds: media.map((m) => m.id), optionMediaIds, targets, schedule };
}

/** The status, time and first events a schedule gives a Post. */
function describeSchedule(schedule: Schedule, now: number) {
  switch (schedule.kind) {
    case "draft":
      return { status: "draft", scheduledAt: null, runAt: null, events: [] } as const;
    case "now":
      return { status: "publishing", scheduledAt: null, runAt: now, events: [{ type: "publishing", message: "Started posting" }] } as const;
    case "at":
      return {
        status: "scheduled",
        scheduledAt: schedule.at,
        runAt: schedule.at,
        events: [{ type: "scheduled", message: `Scheduled for ${new Date(schedule.at).toISOString().slice(0, 16).replace("T", " ")} UTC` }],
      } as const;
  }
}

/**
 * The statements that give a Post its Deliveries and fields, and the Delivery ids to arm (none for a
 * draft). Deliveries start pending; a draft's are never armed.
 */
function buildSaveStatements(env: Env, postId: PostId, checked: CheckedPost, now: number) {
  const db = env.DB;
  const plan = describeSchedule(checked.schedule, now);
  const deliveryIds = checked.targets.map(() => createId<DeliveryId>("del"));
  const attachedIds = [...checked.mediaIds, ...checked.optionMediaIds];
  const statements = [
    ...checked.targets.map(({ channelId, connector }, position) =>
      db
        .prepare(
          `INSERT INTO deliveries (id, post_id, channel_id, connector_id, position, status, attempt_count, auto_retry_count, run_at, state, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, ?, '{}', ?)`,
        )
        .bind(deliveryIds[position], postId, channelId, connector.id, position, plan.runAt ?? 0, now),
    ),
    ...plan.events.map((event) => addPostEvent(db, { postId, deliveryId: null, type: event.type, message: event.message, at: now })),
    // Attach the chosen media; on an edit, let go of files no longer chosen (cleanup deletes them later).
    db.prepare(`UPDATE media SET post_id = NULL WHERE post_id = ? AND id NOT IN (SELECT value FROM json_each(?))`).bind(postId, JSON.stringify(attachedIds)),
    db.prepare(`UPDATE media SET post_id = ? WHERE id IN (SELECT value FROM json_each(?))`).bind(postId, JSON.stringify(attachedIds)),
  ];
  return { plan, statements, deliveryIdsToArm: plan.runAt === null ? [] : deliveryIds };
}

async function armAll(env: Env, deliveryIds: DeliveryId[], runAt: number | null): Promise<void> {
  if (runAt === null) return;
  for (const deliveryId of deliveryIds) {
    try {
      await armDelivery(env, deliveryId, runAt);
    } catch (error) {
      // The Post is saved; the cron re-arms Deliveries whose alarm is missing.
      console.error(`Couldn't arm delivery ${deliveryId}:`, error);
    }
  }
}

/** Saves a new Post and starts its Deliveries. Throws PostRejectedError. */
export async function createPost(env: Env, input: PostInput, source: PostSource, origin: string): Promise<PostDetail> {
  const now = Date.now();
  const checked = await checkPostInput(env, input, now, null);
  const postId = createId<PostId>("post");
  const db = env.DB;
  const { plan, statements, deliveryIdsToArm } = buildSaveStatements(env, postId, checked, now);
  await db.batch([
    db
      .prepare(
        `INSERT INTO posts (id, text, text_by_connector, options_by_connector, media_ids, status, scheduled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(postId, checked.text, JSON.stringify(checked.textByConnector), JSON.stringify(checked.optionsByConnector), JSON.stringify(checked.mediaIds), plan.status, plan.scheduledAt, now, now),
    addPostEvent(db, { postId, deliveryId: null, type: "created", message: source === "mcp" ? "Created from an MCP client" : "Created from the web app", at: now }),
    ...statements,
  ]);
  await armAll(env, deliveryIdsToArm, plan.runAt);
  return (await readPostDetail(env, postId, origin))!;
}

/**
 * Changes a draft or scheduled Post. Fields left out keep their values. The Post is first locked as a
 * draft in one statement that also checks no Delivery has started, so an alarm firing meanwhile can't
 * claim a Delivery this edit is replacing. Throws PostRejectedError.
 */
export async function updatePost(env: Env, postId: PostId, patch: Partial<PostInput>, origin: string): Promise<PostDetail> {
  const now = Date.now();
  const db = env.DB;
  const current = await readPostDetail(env, postId, origin);
  if (!current) throw new PostRejectedError("not_found", "No such post.");
  const { post } = current;
  if (post.status !== "draft" && post.status !== "scheduled") throw new PostRejectedError("conflict", "This post has started publishing, so it can't be changed.");
  if (!isPlainObject(patch)) throw new PostRejectedError("validation", "Send the changes as a JSON object.");

  const merged: PostInput = {
    text: patch.text ?? post.text,
    textByConnector: patch.textByConnector ?? post.textByConnector,
    optionsByConnector: patch.optionsByConnector ?? post.optionsByConnector,
    channelIds: patch.channelIds ?? current.deliveries.map((d) => d.channelId),
    mediaIds: patch.mediaIds ?? post.mediaIds,
    schedule: patch.schedule ?? (post.status === "scheduled" && post.scheduledAt !== null ? { kind: "at", at: Math.max(post.scheduledAt, now) } : { kind: "draft" }),
  };
  const checked = await checkPostInput(env, merged, now, postId);

  const locked = await db
    .prepare(
      `UPDATE posts SET status = 'draft', updated_at = ? WHERE id = ? AND status IN ('draft', 'scheduled')
       AND NOT EXISTS (SELECT 1 FROM deliveries WHERE post_id = ? AND status <> 'pending')`,
    )
    .bind(now, postId, postId)
    .run();
  if (!locked.meta.changes) throw new PostRejectedError("conflict", "This post has started publishing, so it can't be changed.");

  const { plan, statements, deliveryIdsToArm } = buildSaveStatements(env, postId, checked, now);
  let oldDeliveryIds: DeliveryId[];
  try {
    oldDeliveryIds = await listDeliveryIds(db, postId);
    await db.batch([
      db.prepare("DELETE FROM deliveries WHERE post_id = ?").bind(postId),
      db
        .prepare("UPDATE posts SET text = ?, text_by_connector = ?, options_by_connector = ?, media_ids = ?, status = ?, scheduled_at = ?, updated_at = ? WHERE id = ?")
        .bind(checked.text, JSON.stringify(checked.textByConnector), JSON.stringify(checked.optionsByConnector), JSON.stringify(checked.mediaIds), plan.status, plan.scheduledAt, now, postId),
      ...statements,
    ]);
  } catch (error) {
    // The save rolled back: unlock, so a scheduled Post still publishes as it was.
    await db.prepare("UPDATE posts SET status = ? WHERE id = ? AND status = 'draft'").bind(post.status, postId).run();
    throw error;
  }
  await Promise.all(oldDeliveryIds.map((id) => cancelDelivery(env, id).catch((error: unknown) => console.error(`Couldn't cancel delivery ${id}:`, error))));
  await armAll(env, deliveryIdsToArm, plan.runAt);
  return (await readPostDetail(env, postId, origin))!;
}

/**
 * A new draft with a Post's text, Channels and options. Files are copied only when asked; once deleted
 * they can't be (media_deleted), and the user posts again without them. Throws PostRejectedError.
 */
/** Options with their file references removed. */
function withoutOptionMedia(optionsByConnector: Partial<Record<ConnectorId, JsonObject>>): Partial<Record<ConnectorId, JsonObject>> {
  const result: Partial<Record<ConnectorId, JsonObject>> = {};
  for (const [connectorId, options] of Object.entries(optionsByConnector) as [ConnectorId, JsonObject][]) {
    const connector = findConnector(connectorId);
    const keys = connector ? listOptionMediaKeys(connector) : [];
    result[connectorId] = Object.fromEntries(Object.entries(options).filter(([key]) => !keys.includes(key))) as JsonObject;
  }
  return result;
}

export async function duplicatePost(env: Env, postId: PostId, shouldCopyMedia: boolean, origin: string): Promise<PostDetail> {
  const original = await readPostDetail(env, postId, origin);
  if (!original) throw new PostRejectedError("not_found", "No such post.");
  const { post, deliveries } = original;
  if (shouldCopyMedia && original.media.some((m) => m.deletedAt !== null)) {
    throw new PostRejectedError("media_deleted", "The files were deleted from yt-mcp after posting. Duplicate without them and attach them again.", "mediaIds");
  }
  const copies = shouldCopyMedia ? await Promise.all((await listMediaRows(env.DB, post.mediaIds)).map((row) => copyMedia(env, row))) : [];
  const existingChannelIds = [];
  for (const channelId of new Set(deliveries.map((d) => d.channelId))) if (await findChannel(env.DB, channelId)) existingChannelIds.push(channelId);
  const input: PostInput = {
    text: post.text,
    textByConnector: post.textByConnector,
    // Files options point at belong to the original; the copy chooses its own.
    optionsByConnector: withoutOptionMedia(post.optionsByConnector),
    channelIds: existingChannelIds,
    mediaIds: copies.map((m) => m.id as MediaId),
    schedule: { kind: "draft" },
  };
  return createPost(env, input, "web", origin);
}
