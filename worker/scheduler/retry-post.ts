// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Retry button: exactly one attempt for a failed Post, with no automatic retries and no
 * notification after it. It goes on from the saved upload state: the Connector checks that YouTube's
 * session still exists and starts a new one if not. Refused unless it failed, while the Channel needs reconnecting, and once its
 * video was deleted.
 */
import type { PostDetail } from "../../shared/api";
import type { PostId } from "../../shared/domain";
import { findChannel } from "../channels/channel-store";
import type { Env } from "../env";
import { PostRejectedError } from "../posts/post-media";
import { addPostEvent, readPostDetail } from "../posts/post-store";
import { armPost } from "./post-alarm";

/** Starts one more attempt of a failed Post. Throws PostRejectedError. */
export async function retryPost(env: Env, postId: PostId, origin: string): Promise<PostDetail> {
  const detail = await readPostDetail(env, postId, origin);
  if (!detail) throw new PostRejectedError("not_found", "No such post.");
  const { post } = detail;
  if (post.status !== "failed") throw new PostRejectedError("conflict", "Only a failed post can be retried, and not while it uploads.");
  if (post.retryBlock === "media_deleted" || post.mediaDeletedAt !== null) {
    throw new PostRejectedError("media_deleted", "The video was deleted from yt-mcp. Upload it again and post it anew.");
  }
  const channel = await findChannel(env.DB, post.channelId);
  if (!channel) throw new PostRejectedError("conflict", "The channel was disconnected. Post the video to another channel.");
  if (channel.status === "needs_reconnect") throw new PostRejectedError("needs_reconnect", `Reconnect ${channel.label} first, then try again.`);

  const now = Date.now();
  const [started] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET status = 'pending', is_manual_attempt = 1, retry_block = NULL, error = NULL, run_at = ?, updated_at = ?
       WHERE id = ? AND status = 'failed'`,
    ).bind(now, now, postId),
    addPostEvent(env.DB, { postId, type: "manual_retry", message: `Trying ${channel.label} again`, at: now }),
  ]);
  if (started?.meta.changes) await armPost(env, postId, now);
  return (await readPostDetail(env, postId, origin))!;
}
