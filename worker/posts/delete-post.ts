// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { PostId } from "../../shared/domain";
import type { Env } from "../env";
import { deleteUnusedMedia } from "../media/media-cleanup";
import { cancelPost } from "../scheduler/post-alarm";
import { deletePostRows, findPostRow } from "./post-store";

/** Deletes a Post, stops its upload, and deletes its files unless another Post still needs them. False when there's no such Post. */
export async function deletePost(env: Env, postId: PostId): Promise<boolean> {
  const row = await findPostRow(env.DB, postId);
  if (!row) return false;
  // Rows first: an alarm that fires meanwhile finds nothing to do.
  await deletePostRows(env.DB, postId);
  await cancelPost(env, postId).catch((error: unknown) => console.error(`Couldn't cancel post ${postId}:`, error));
  const thumbnailId = (JSON.parse(row.fields) as { thumbnailMediaId?: unknown }).thumbnailMediaId;
  await deleteUnusedMedia(env, [row.media_id, ...(typeof thumbnailId === "string" ? [thumbnailId] : [])]);
  return true;
}
