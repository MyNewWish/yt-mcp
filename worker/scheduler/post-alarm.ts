// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Setting and stopping a Post's alarm from outside its Durable Object. */
import type { Millis, PostId } from "../../shared/domain";
import type { Env } from "../env";
import type { PostObject } from "./post-object";

function getPostObject(env: Env, postId: PostId): DurableObjectStub<PostObject> {
  return env.POST.get(env.POST.idFromName(postId));
}

/** Sets a Post to run at `runAt`. */
export async function armPost(env: Env, postId: PostId, runAt: Millis): Promise<void> {
  await getPostObject(env, postId).arm(postId, runAt);
}

/** Stops a Post's alarm. */
export async function cancelPost(env: Env, postId: PostId): Promise<void> {
  await getPostObject(env, postId).cancel();
}

/** Sets an alarm for now if the Post has none; true when it had to. Never resets progress. */
export async function ensurePostArmed(env: Env, postId: PostId): Promise<boolean> {
  return getPostObject(env, postId).ensureArmed(postId);
}
