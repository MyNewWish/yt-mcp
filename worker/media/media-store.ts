// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Media in D1 and R2: storing uploads and thumbnails, describing them, and opening them for Steps. */
import { MAX_THUMBNAIL_BYTES, MAX_UPLOAD_BYTES, MEDIA_TYPES, type Media, type MediaId, type MediaKind, type MediaType, type PostId } from "../../shared/domain";
import type { Env } from "../env";
import { createId } from "../ids";
import type { MediaHandle } from "../provider";
import { createMediaLink } from "./media-links";
import { checkStorageRoom } from "./storage-limit";

/** A media row as stored. */
export interface MediaRow {
  id: string;
  r2_key: string;
  filename: string;
  type: MediaType;
  size_bytes: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  thumbnail_key: string | null;
  post_id: string | null;
  created_at: number;
  deleted_at: number | null;
}

/** An upload the Worker refused, with the reason in plain words. */
export class MediaRejectedError extends Error {
  constructor(
    message: string,
    readonly code: "validation" | "media_deleted" = "validation",
  ) {
    super(message);
  }
}

/** Checks a thumbnail's type and declared size before its body is read. Throws MediaRejectedError. */
export function checkThumbnail(type: string, sizeBytes: number): void {
  if (type !== "image/webp") throw new MediaRejectedError("Thumbnails must be WebP images.");
  if (!(sizeBytes > 0) || sizeBytes > MAX_THUMBNAIL_BYTES) throw new MediaRejectedError("Thumbnails must be at most 64 KB.");
}

/** What the browser tells us about a file, besides its bytes. */
export interface UploadInput extends Pick<Media, "filename" | "sizeBytes" | "durationMs" | "width" | "height"> {
  /** Not yet checked against MEDIA_TYPES. */
  type: string;
  /** The id chosen in advance (an MCP upload URL names it); a new one otherwise. */
  id?: MediaId;
}

function readKind(type: MediaType): MediaKind {
  return type.startsWith("video/") ? "video" : "image";
}

/** Checks an upload's type and size before any byte is read. Throws MediaRejectedError. */
export function checkUpload(input: Pick<UploadInput, "type" | "sizeBytes">): MediaType {
  if (!MEDIA_TYPES.includes(input.type as MediaType)) throw new MediaRejectedError("That file type isn't accepted. Use JPEG, PNG, GIF, WebP, MP4, MOV or WebM.");
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) throw new MediaRejectedError("The upload had no size. Try again.");
  if (input.sizeBytes > MAX_UPLOAD_BYTES) throw new MediaRejectedError("Files over 100 MB can't be uploaded on the Cloudflare Free plan.");
  return input.type as MediaType;
}

/** Streams a body into R2 without holding it in memory. */
async function putStream(env: Env, key: string, body: ReadableStream, sizeBytes: number, type: string): Promise<void> {
  const fixed = new FixedLengthStream(sizeBytes);
  const piped = body.pipeTo(fixed.writable);
  await env.MEDIA.put(key, fixed.readable, { httpMetadata: { contentType: type } });
  await piped;
}

/** Stores an upload and returns its row. */
export async function storeUpload(env: Env, body: ReadableStream, input: UploadInput): Promise<MediaRow> {
  const type = checkUpload(input);
  await checkStorageRoom(env, input.sizeBytes);
  const id = input.id ?? createId<MediaId>("med");
  const safeName = input.filename.replace(/[^\w.-]+/g, "_").slice(-80) || "file";
  const key = `media/${id}/${safeName}`;
  await putStream(env, key, body, input.sizeBytes, type);
  const row: MediaRow = {
    id,
    r2_key: key,
    filename: input.filename.slice(0, 200) || "file",
    type,
    size_bytes: input.sizeBytes,
    duration_ms: input.durationMs,
    width: input.width,
    height: input.height,
    thumbnail_key: null,
    post_id: null,
    created_at: Date.now(),
    deleted_at: null,
  };
  await env.DB.prepare(
    `INSERT INTO media (id, r2_key, filename, type, size_bytes, duration_ms, width, height, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(row.id, row.r2_key, row.filename, row.type, row.size_bytes, row.duration_ms, row.width, row.height, row.created_at)
    .run();
  return row;
}

/** Stores the browser-made WebP thumbnail. Throws MediaRejectedError. */
export async function storeThumbnail(env: Env, mediaId: MediaId, type: string, bytes: ArrayBuffer): Promise<MediaRow | null> {
  checkThumbnail(type, bytes.byteLength);
  const row = await findMediaRow(env.DB, mediaId);
  if (!row) return null;
  if (row.deleted_at !== null) throw new MediaRejectedError("This file was already deleted, so its thumbnail can't be made.", "media_deleted");
  const key = `thumbnails/${mediaId}.webp`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
  await env.DB.prepare("UPDATE media SET thumbnail_key = ? WHERE id = ?").bind(key, mediaId).run();
  return { ...row, thumbnail_key: key };
}

/** Copies a stored file and its thumbnail as a new upload, for a duplicated Post. */
export async function copyMedia(env: Env, row: MediaRow): Promise<MediaRow> {
  const object = await env.MEDIA.get(row.r2_key);
  if (!object) throw new MediaRejectedError(`${row.filename} is missing from storage.`);
  const copy = await storeUpload(env, object.body, {
    type: row.type,
    sizeBytes: row.size_bytes,
    filename: row.filename,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
  });
  const thumbnail = row.thumbnail_key ? await env.MEDIA.get(row.thumbnail_key) : null;
  return thumbnail ? ((await storeThumbnail(env, copy.id as MediaId, "image/webp", await thumbnail.arrayBuffer())) ?? copy) : copy;
}

/** One media row, or null. */
export async function findMediaRow(db: D1Database, id: MediaId): Promise<MediaRow | null> {
  return db.prepare("SELECT * FROM media WHERE id = ?").bind(id).first<MediaRow>();
}

/** Media rows in the order of `ids`; missing ones are left out. */
export async function listMediaRows(db: D1Database, ids: readonly string[]): Promise<MediaRow[]> {
  if (ids.length === 0) return [];
  // One JSON parameter, however many ids: D1 binds at most 100.
  const { results } = await db.prepare("SELECT * FROM media WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<MediaRow>();
  return ids.map((id) => results.find((r) => r.id === id)).filter((r): r is MediaRow => r !== undefined);
}

/** A media row as the API shows it, with signed links built for `origin`. */
export async function toMedia(env: Env, row: MediaRow, origin: string): Promise<Media> {
  const id = row.id as MediaId;
  return {
    id,
    filename: row.filename,
    type: row.type,
    kind: readKind(row.type),
    sizeBytes: row.size_bytes,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    thumbnailUrl: row.thumbnail_key ? await createMediaLink(env.ENCRYPTION_KEY, origin, id, "thumbnail") : null,
    url: row.deleted_at === null ? await createMediaLink(env.ENCRYPTION_KEY, origin, id, "media") : null,
    postId: row.post_id as PostId | null,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  };
}

/** What a Provider's checks see of a file. */
export function toMediaFacts(row: MediaRow) {
  return {
    id: row.id as MediaId,
    type: row.type,
    kind: readKind(row.type),
    sizeBytes: row.size_bytes,
    filename: row.filename,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
  };
}

/** Handles a publish Step reads files through; links point at `origin` (the recorded instance URL). */
export async function createMediaHandles(env: Env, rows: MediaRow[], origin: string): Promise<MediaHandle[]> {
  return Promise.all(
    rows.map(async (row) => ({
      ...toMediaFacts(row),
      url: await createMediaLink(env.ENCRYPTION_KEY, origin, row.id as MediaId, "media"),
      async open(range?: { offset: number; length: number }) {
        const object = await env.MEDIA.get(row.r2_key, range ? { range } : undefined);
        if (!object) throw new Error(`${row.filename} is missing from storage.`);
        return object.body;
      },
    })),
  );
}

/** Serves a file or thumbnail, with Range support. The caller has checked the link. */
export async function serveMediaObject(env: Env, request: Request, key: string, type: string): Promise<Response> {
  const isRanged = request.headers.has("range");
  const object = await env.MEDIA.get(key, isRanged ? { range: request.headers } : undefined);
  if (!object) return new Response("Not found", { status: 404 });
  const headers = new Headers({
    "content-type": type,
    etag: object.httpEtag,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
    "content-disposition": "inline",
  });
  const range = object.range && "offset" in object.range ? object.range : null;
  const offset = range?.offset ?? 0;
  const length = range?.length ?? object.size - offset;
  if (isRanged && (offset > 0 || length < object.size)) {
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
  }
  headers.set("content-length", String(object.size));
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
