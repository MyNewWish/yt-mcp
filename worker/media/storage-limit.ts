// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The media storage limit: uploads are refused before any byte is read when they would take stored
 * Media past it. Usage is the sum of the sizes recorded in D1 for files not yet deleted; R2's binding
 * can't report a bucket's size without listing every object.
 */
import { DEFAULT_MEDIA_STORAGE_LIMIT_GB, type MediaStorage } from "../../shared/api";
import type { Env } from "../env";
import { MediaRejectedError } from "./media-store";

const BYTES_PER_GB = 1024 ** 3;

/** MEDIA_STORAGE_LIMIT_GB as a number of GB, or null when it isn't a positive number. */
export function parseMediaStorageLimitGb(text: string | undefined): number | null {
  if (text === undefined || text.trim() === "") return DEFAULT_MEDIA_STORAGE_LIMIT_GB;
  const gb = Number(text.trim());
  return Number.isFinite(gb) && gb > 0 ? gb : null;
}

/** The limit in bytes; an invalid MEDIA_STORAGE_LIMIT_GB falls back to the default (and is a configuration warning). */
function readLimitBytes(env: Env): number {
  return Math.floor((parseMediaStorageLimitGb(env.MEDIA_STORAGE_LIMIT_GB) ?? DEFAULT_MEDIA_STORAGE_LIMIT_GB) * BYTES_PER_GB);
}

/** Stored Media and the limit. */
export async function readMediaStorage(env: Env): Promise<MediaStorage> {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS used FROM media WHERE deleted_at IS NULL").first<{ used: number }>();
  return { usedBytes: row?.used ?? 0, limitBytes: readLimitBytes(env) };
}

function describeGb(bytes: number): string {
  return `${Math.round((bytes / BYTES_PER_GB) * 100) / 100} GB`;
}

/** Throws MediaRejectedError when `sizeBytes` more would take stored Media past the limit. */
export async function checkStorageRoom(env: Env, sizeBytes: number): Promise<void> {
  const { usedBytes, limitBytes } = await readMediaStorage(env);
  if (usedBytes + sizeBytes <= limitBytes) return;
  throw new MediaRejectedError(
    `Fanout's media storage is full (${describeGb(usedBytes)} of ${describeGb(limitBytes)}). It frees up as Posts publish, or delete drafts with media. To allow more, raise the MEDIA_STORAGE_LIMIT_GB secret.`,
  );
}
