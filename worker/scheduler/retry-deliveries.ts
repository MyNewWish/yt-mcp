// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Retry button (and the MCP retry tool): exactly one attempt per failed Delivery, with no automatic
 * retries and no notification after it. Refused while an attempt runs, while the Account needs
 * reconnecting, and once the Post's media was deleted.
 */
import type { PostDetail } from "../../shared/api";
import type { DeliveryId, PostId } from "../../shared/domain";
import { findAccount } from "../accounts/account-store";
import type { Env } from "../env";
import { PostRejectedError } from "../posts/create-post";
import { addPostEvent, readPostDetail } from "../posts/post-store";
import { findConnector } from "../connectors/registry";
import { armDelivery } from "./delivery-alarm";

/** Retries the named failed Deliveries, or every failed one when none are named. Throws PostRejectedError. */
export async function retryDeliveries(env: Env, postId: PostId, deliveryIds: readonly DeliveryId[] | undefined, origin: string): Promise<PostDetail> {
  const detail = await readPostDetail(env, postId, origin);
  if (!detail) throw new PostRejectedError("not_found", "No such post.");
  const chosen = deliveryIds ? detail.deliveries.filter((d) => deliveryIds.includes(d.id)) : detail.deliveries;
  if (deliveryIds && chosen.length !== new Set(deliveryIds).size) throw new PostRejectedError("not_found", "One of those deliveries isn't part of this post.");
  const failed = chosen.filter((d) => d.status === "failed");
  if (failed.length === 0 || (deliveryIds && failed.length !== chosen.length)) {
    throw new PostRejectedError("conflict", "Only failed deliveries can be retried, and not while a retry is running.");
  }

  for (const delivery of failed) {
    const name = findConnector(delivery.connectorId)?.name ?? delivery.connectorId;
    if (delivery.retryBlock === "media_deleted") {
      throw new PostRejectedError("media_deleted", "The files were deleted from yt-mcp after posting. Duplicate the post and attach them again.");
    }
    const account = await findAccount(env.DB, delivery.accountId);
    if (!account) throw new PostRejectedError("conflict", `The ${name} account was disconnected. Duplicate the post and choose another account.`);
    if (account.status === "needs_reconnect") throw new PostRejectedError("needs_reconnect", `Reconnect ${name} · ${account.label} first, then try again.`);
  }

  const now = Date.now();
  const db = env.DB;
  const results = await db.batch([
    ...failed.map((delivery) =>
      db
        .prepare(
          `UPDATE deliveries SET status = 'pending', is_manual_attempt = 1, retry_block = NULL, error = NULL, run_at = ?, state = '{}', updated_at = ?
           WHERE id = ? AND status = 'failed'`,
        )
        .bind(now, now, delivery.id),
    ),
    ...failed.map((delivery) => {
      const account = detail.deliveries.find((d) => d.id === delivery.id)!;
      return addPostEvent(db, { postId, deliveryId: delivery.id, type: "manual_retry", message: `Trying ${findConnector(account.connectorId)?.name ?? account.connectorId} again`, at: now });
    }),
    // Its Deliveries may start again.
    db.prepare("UPDATE posts SET status = 'publishing', updated_at = ? WHERE id = ?").bind(now, postId),
  ]);
  const startedIds = failed.filter((_, index) => results[index]?.meta.changes).map((d) => d.id);
  await Promise.all(startedIds.map((id) => armDelivery(env, id, now)));
  return (await readPostDetail(env, postId, origin))!;
}
