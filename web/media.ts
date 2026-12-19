// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Media in the browser: reading a file's size and length, making its small WebP thumbnail (a shrunk
 * image, or a video's first frame), and uploading both. The server never makes thumbnails.
 */
import { MAX_THUMBNAIL_BYTES, type Media, type MediaId } from "../shared/domain";
import type { ApiError } from "../shared/api";
import { ApiRequestError, callApi } from "./api";

/** The thumbnail's longest side. */
const THUMBNAIL_SIDE_PX = 320;
/** How long to wait for a file to load before giving up on its facts or thumbnail. */
const LOAD_TIMEOUT_MS = 15_000;


function waitFor(target: EventTarget, okEvent: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), LOAD_TIMEOUT_MS);
    target.addEventListener(okEvent, () => (clearTimeout(timer), resolve()), { once: true });
    target.addEventListener("error", () => (clearTimeout(timer), reject(new Error("couldn't load"))), { once: true });
  });
}

/** Loads an image or a video's first frame from a URL into something a canvas can draw. */
async function loadFrame(url: string, isVideo: boolean): Promise<{ source: CanvasImageSource; width: number; height: number; durationMs: number | null }> {
  if (!isVideo) {
    const image = new Image();
    image.src = url;
    await waitFor(image, "load");
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, durationMs: null };
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  await waitFor(video, "loadeddata");
  // The very first frame is often black; a tenth of a second in is the first real one.
  video.currentTime = Math.min(0.1, video.duration || 0);
  await waitFor(video, "seeked");
  return { source: video, width: video.videoWidth, height: video.videoHeight, durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null };
}

/** Draws a frame small and encodes it as WebP, lowering quality until it fits. */
async function encodeThumbnail(frame: { source: CanvasImageSource; width: number; height: number }): Promise<Blob | null> {
  const scale = Math.min(1, THUMBNAIL_SIDE_PX / Math.max(frame.width, frame.height, 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(frame.width * scale));
  canvas.height = Math.max(1, Math.round(frame.height * scale));
  canvas.getContext("2d")?.drawImage(frame.source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.8, 0.6, 0.4]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (blob && blob.type === "image/webp" && blob.size <= MAX_THUMBNAIL_BYTES) return blob;
  }
  return null;
}

/** Reads a file's facts and makes its thumbnail; either may be missing if the browser can't decode it. */
async function inspectFile(file: File): Promise<{ facts: Pick<Media, "width" | "height" | "durationMs">; thumbnail: Blob | null }> {
  const url = URL.createObjectURL(file);
  try {
    const frame = await loadFrame(url, file.type.startsWith("video/"));
    return { facts: { width: frame.width, height: frame.height, durationMs: frame.durationMs }, thumbnail: await encodeThumbnail(frame) };
  } catch {
    return { facts: { width: null, height: null, durationMs: null }, thumbnail: null };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** POST /api/media through XMLHttpRequest, because fetch can't report upload progress. */
function sendMedia(file: File, headers: Record<string, string>, onProgress: (fraction: number) => void): Promise<Media> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/media");
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.responseType = "json";
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onerror = () => reject(new Error("couldn't be reached"));
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve(request.response as Media);
      const error = (request.response as ApiError | null)?.error;
      reject(new ApiRequestError(request.status, error?.code ?? "internal", error?.message ?? "Something went wrong.", error?.field ?? null));
    };
    request.send(file);
  });
}

/** Uploads a file and its thumbnail, reporting how much has been sent. Throws ApiRequestError when the server refuses it. */
export async function uploadFile(file: File, onProgress?: (fraction: number) => void): Promise<Media> {
  const { facts, thumbnail } = await inspectFile(file);
  const headers: Record<string, string> = { "content-type": file.type, "x-filename": encodeURIComponent(file.name) };
  if (facts.width) headers["x-width"] = String(facts.width);
  if (facts.height) headers["x-height"] = String(facts.height);
  if (facts.durationMs) headers["x-duration-ms"] = String(facts.durationMs);
  const media = onProgress ? await sendMedia(file, headers, onProgress) : await callApi("POST /api/media", { body: file, headers });
  if (!thumbnail) return media;
  return saveThumbnail(media.id, thumbnail).catch(() => media);
}

function saveThumbnail(mediaId: MediaId, thumbnail: Blob): Promise<Media> {
  return callApi("PUT /api/media/:mediaId/thumbnail", { params: { mediaId }, body: thumbnail, headers: { "content-type": "image/webp" } });
}

/**
 * Makes the missing thumbnail of media that arrived without one (uploaded through MCP), while the file
 * still exists. Returns the updated media, or null when it can't.
 */
export async function fillMissingThumbnail(media: Media): Promise<Media | null> {
  if (media.thumbnailUrl || !media.url) return null;
  try {
    const frame = await loadFrame(media.url, media.kind === "video");
    const thumbnail = await encodeThumbnail(frame);
    return thumbnail ? await saveThumbnail(media.id, thumbnail) : null;
  } catch {
    return null;
  }
}
