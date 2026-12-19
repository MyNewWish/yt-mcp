// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Media in the database and the media folder: storing uploads and thumbnails, describing them, and opening them for uploads. */
import { MAX_THUMBNAIL_BYTES, MAX_UPLOAD_BYTES, MEDIA_TYPES, type Media, type MediaId, type MediaKind, type MediaType } from "../../shared/domain";
import type { Env } from "../env";
import { createId } from "../ids";
import type { MediaHandle } from "../connector";
import { createMediaLink } from "./media-links";
import type { ByteRange } from "../storage/media-folder";
import type { SqliteDatabase } from "../storage/sqlite-database";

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
  if (input.sizeBytes > MAX_UPLOAD_BYTES) throw new MediaRejectedError("Files over 256 GB can't be uploaded: YouTube takes none larger.");
  return input.type as MediaType;
}

/** Stores an upload and returns its row. */
export async function storeUpload(env: Env, body: ReadableStream, input: UploadInput): Promise<MediaRow> {
  const type = checkUpload(input);
  const id = input.id ?? createId<MediaId>("med");
  // Named by id alone: the data folder holds one file per Media.
  const key: string = id;
  // Streamed to disk, never held in memory.
  await env.MEDIA.put(key, body, input.sizeBytes);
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
  const key = `${mediaId}.webp`;
  await env.MEDIA.put(key, bytes, bytes.byteLength);
  await env.DB.prepare("UPDATE media SET thumbnail_key = ? WHERE id = ?").bind(key, mediaId).run();
  return { ...row, thumbnail_key: key };
}

/** One media row, or null. */
export async function findMediaRow(db: SqliteDatabase, id: MediaId): Promise<MediaRow | null> {
  return db.prepare("SELECT * FROM media WHERE id = ?").bind(id).first<MediaRow>();
}

/** Media rows in the order of `ids`; missing ones are left out. */
export async function listMediaRows(db: SqliteDatabase, ids: readonly string[]): Promise<MediaRow[]> {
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
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  };
}

/** What a Connector's checks see of a file. */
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

/** Handles publish reads files through; links point at `origin` (the recorded instance URL). */
export async function createMediaHandles(env: Env, rows: MediaRow[], origin: string): Promise<MediaHandle[]> {
  return Promise.all(
    rows.map(async (row) => ({
      ...toMediaFacts(row),
      url: await createMediaLink(env.ENCRYPTION_KEY, origin, row.id as MediaId, "media"),
      async open() {
        if ((await env.MEDIA.readSizeBytes(row.r2_key)) === null) throw new Error(`${row.filename} is missing from storage.`);
        return env.MEDIA.read(row.r2_key);
      },
    })),
  );
}

/**
 * Reads a Range header's "bytes=a-b", "bytes=a-" and "bytes=-n" against a file of `sizeBytes`: null for
 * no range (or one in another form, served whole), "unsatisfiable" for one outside the file.
 */
function parseRange(header: string | null, sizeBytes: number): ByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const [, start, end] = match;
  if (!start) {
    const length = Math.min(Number(end), sizeBytes);
    return length > 0 ? { offset: sizeBytes - length, length } : "unsatisfiable";
  }
  const offset = Number(start);
  const last = end ? Math.min(Number(end), sizeBytes - 1) : sizeBytes - 1;
  return offset < sizeBytes && last >= offset ? { offset, length: last - offset + 1 } : "unsatisfiable";
}

/** Serves a file or thumbnail, with Range support. The caller has checked the link. */
export async function serveMediaObject(env: Env, request: Request, key: string, type: string): Promise<Response> {
  const sizeBytes = await env.MEDIA.readSizeBytes(key);
  if (sizeBytes === null) return new Response("Not found", { status: 404 });
  const range = parseRange(request.headers.get("range"), sizeBytes);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${sizeBytes}` } });
  const headers = new Headers({
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
    "content-disposition": "inline",
  });
  const isHead = request.method === "HEAD";
  if (range && range.length < sizeBytes) {
    headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${sizeBytes}`);
    headers.set("content-length", String(range.length));
    return new Response(isHead ? null : env.MEDIA.read(key, range), { status: 206, headers });
  }
  headers.set("content-length", String(sizeBytes));
  return new Response(isHead ? null : env.MEDIA.read(key), { headers });
}
