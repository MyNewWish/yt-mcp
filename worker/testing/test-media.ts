// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { MediaId, MediaType } from "../../shared/domain";
import type { MediaHandle } from "../connector";

/** What a test media file looks like. */
export interface TestMediaInput {
  type: MediaType;
  sizeBytes?: number;
  durationMs?: number | null;
  width?: number;
  height?: number;
  filename?: string;
}

/** A media handle over in-memory bytes (every byte is 7), with range reads. */
export function createTestMedia(input: TestMediaInput, id = "media_1"): MediaHandle {
  const sizeBytes = input.sizeBytes ?? 1024;
  const kind = input.type.startsWith("video/") ? "video" : "image";
  return {
    id: id as MediaId,
    type: input.type,
    kind,
    sizeBytes,
    filename: input.filename ?? (kind === "video" ? "clip.mp4" : "photo.jpg"),
    durationMs: input.durationMs ?? (kind === "video" ? 30_000 : null),
    width: input.width ?? 1080,
    height: input.height ?? 1920,
    url: `https://yt-mcp.example.workers.dev/media/${id}?sig=test`,
    async open(range) {
      const length = range ? Math.min(range.length, sizeBytes - range.offset) : sizeBytes;
      return new Response(new Uint8Array(length).fill(7)).body as ReadableStream<Uint8Array>;
    },
  };
}
