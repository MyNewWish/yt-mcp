// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { PostId } from "../../shared/domain";
import type { Env } from "../env";
import { deleteUnusedMedia } from "../media/media-cleanup";
import { deletePostRows, findPostRow } from "./post-store";

/** Deletes a Post, takes it out of the queue, and deletes its files unless another Post still needs them. False when there's no such Post. */
export async function deletePost(env: Env, postId: PostId): Promise<boolean> {
  const row = await findPostRow(env.DB, postId);
  if (!row) return false;
  // A queued Post that is gone is skipped; one already uploading finishes on YouTube.
  await deletePostRows(env.DB, postId);
  const thumbnailId = (JSON.parse(row.fields) as { thumbnailMediaId?: unknown }).thumbnailMediaId;
  await deleteUnusedMedia(env, [row.media_id, ...(typeof thumbnailId === "string" ? [thumbnailId] : [])]);
  return true;
}
