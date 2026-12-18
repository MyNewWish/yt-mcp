// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { PostId } from "../../shared/domain";
import type { Env } from "../env";
import { deleteAllPostMedia } from "../media/media-cleanup";
import { cancelDelivery } from "../scheduler/delivery-alarm";
import { deletePostRows, findPostRow, listDeliveryIds } from "./post-store";

/** Deletes a Post, its files, and its Deliveries' alarms. False when there's no such Post. */
export async function deletePost(env: Env, postId: PostId): Promise<boolean> {
  if (!(await findPostRow(env.DB, postId))) return false;
  const deliveryIds = await listDeliveryIds(env.DB, postId);
  // Rows first: an alarm that fires meanwhile finds nothing to do.
  await deletePostRows(env.DB, postId);
  await deleteAllPostMedia(env, postId);
  await Promise.all(deliveryIds.map((id) => cancelDelivery(env, id).catch((error: unknown) => console.error(`Couldn't cancel delivery ${id}:`, error))));
  return true;
}
