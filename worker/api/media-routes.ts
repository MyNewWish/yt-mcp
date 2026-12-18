// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/media (signed in) and the public, signed /media links. */
import { Hono } from "hono";
import type { MediaId } from "../../shared/domain";
import { buildActor, recordActivity } from "../activity/activity-log";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { isMediaLinkValid, readUploadLink } from "../media/media-links";
import { checkThumbnail, findMediaRow, MediaRejectedError, serveMediaObject, storeThumbnail, storeUpload, toMedia } from "../media/media-store";

/** A whole number from a header, or null. */
function readNumberHeader(request: Request, name: string): number | null {
  const value = Number(request.headers.get(name));
  return request.headers.has(name) && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function decodeFilename(value: string | null): string {
  try {
    return decodeURIComponent(value ?? "");
  } catch {
    return value ?? "";
  }
}

/** /api/media: uploads and thumbnails; signed in. */
export const mediaApiRoutes = new Hono<AppEnv>();

mediaApiRoutes.post("/", async (c) => {
  const request = c.req.raw;
  if (!request.body) return createErrorResponse("validation", "Send the file as the request body.");
  try {
    const row = await storeUpload(c.env, request.body, {
      type: (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase(),
      sizeBytes: Number(request.headers.get("content-length")),
      filename: decodeFilename(request.headers.get("x-filename")),
      durationMs: readNumberHeader(request, "x-duration-ms"),
      width: readNumberHeader(request, "x-width"),
      height: readNumberHeader(request, "x-height"),
    });
    const media = await toMedia(c.env, row, new URL(request.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), { action: "media_upload", target: { kind: "media", id: media.id }, detail: { type: media.type, sizeBytes: media.sizeBytes } });
    return c.json(media);
  } catch (error) {
    if (error instanceof MediaRejectedError) return createErrorResponse("validation", error.message);
    throw error;
  }
});

mediaApiRoutes.put("/:mediaId/thumbnail", async (c) => {
  const request = c.req.raw;
  try {
    // Refuse a large body before reading it; storeThumbnail checks the actual bytes again.
    const declaredBytes = request.headers.get("content-length");
    if (declaredBytes !== null) checkThumbnail(request.headers.get("content-type") ?? "", Number(declaredBytes));
    const row = await storeThumbnail(c.env, c.req.param("mediaId") as MediaId, request.headers.get("content-type") ?? "", await request.arrayBuffer());
    if (!row) return createErrorResponse("not_found", "No such media.");
    return c.json(await toMedia(c.env, row, new URL(request.url).origin));
  } catch (error) {
    if (error instanceof MediaRejectedError) return createErrorResponse(error.code, error.message);
    throw error;
  }
});

/** /media/:mediaId and /media/:mediaId/thumbnail: public, but only with a valid signed link. */
export const mediaLinkRoutes = new Hono<{ Bindings: Env }>();

/** An MCP client's upload, to the single-use URL create_media_upload returned. */
mediaLinkRoutes.put("/uploads/:mediaId", async (c) => {
  const request = c.req.raw;
  const grant = await readUploadLink(c.env.ENCRYPTION_KEY, c.req.param("mediaId") as MediaId, new URL(request.url));
  if (!grant) return createErrorResponse("validation", "This upload URL is invalid or has expired. Ask for a new one with create_media_upload.");
  if (await findMediaRow(c.env.DB, grant.mediaId)) return createErrorResponse("conflict", "This upload URL was already used. Ask for a new one with create_media_upload.");
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== grant.type) return createErrorResponse("validation", `Send the file with Content-Type: ${grant.type}, as the upload was created.`);
  if (Number(request.headers.get("content-length")) !== grant.sizeBytes) return createErrorResponse("validation", `Send exactly ${grant.sizeBytes} bytes, with that Content-Length, as the upload was created.`);
  if (!request.body) return createErrorResponse("validation", "Send the file as the request body.");
  try {
    const row = await storeUpload(c.env, request.body, { id: grant.mediaId, type, sizeBytes: grant.sizeBytes, filename: grant.filename, durationMs: null, width: null, height: null });
    // No session here: the entry belongs to the email and AI client the signed grant names.
    const actor = buildActor(request, grant.email, { clientId: grant.clientId, clientName: grant.clientName });
    await recordActivity(c.env.DB, actor, { action: "media_upload", target: { kind: "media", id: grant.mediaId }, detail: { type, sizeBytes: grant.sizeBytes } });
    return c.json(await toMedia(c.env, row, new URL(request.url).origin));
  } catch (error) {
    if (error instanceof MediaRejectedError) return createErrorResponse("validation", error.message);
    throw error;
  }
});

mediaLinkRoutes.get("/:mediaId/thumbnail", async (c) => {
  const mediaId = c.req.param("mediaId") as MediaId;
  if (!(await isMediaLinkValid(c.env.ENCRYPTION_KEY, mediaId, "thumbnail", new URL(c.req.url)))) return c.text("This link has expired.", 403);
  const row = await findMediaRow(c.env.DB, mediaId);
  if (!row?.thumbnail_key) return c.text("Not found", 404);
  return serveMediaObject(c.env, c.req.raw, row.thumbnail_key, "image/webp");
});

mediaLinkRoutes.get("/:mediaId", async (c) => {
  const mediaId = c.req.param("mediaId") as MediaId;
  if (!(await isMediaLinkValid(c.env.ENCRYPTION_KEY, mediaId, "media", new URL(c.req.url)))) return c.text("This link has expired.", 403);
  const row = await findMediaRow(c.env.DB, mediaId);
  if (!row || row.deleted_at !== null) return c.text("Not found", 404);
  return serveMediaObject(c.env, c.req.raw, row.r2_key, row.type);
});
