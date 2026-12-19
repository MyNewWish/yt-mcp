// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The upload queue: Posts wait in line, oldest first, and at most two upload at once. It lives in
 * memory, so a restart empties it; the next start fails what was left (see failInterruptedPosts).
 */
import type { PostId } from "../../shared/domain";

/** Uploads running at once. */
const MAX_RUNNING_COUNT = 2;

/** The line of Posts waiting to upload, run oldest first, at most two at once, in memory. */
export class UploadQueue {
  private readonly waiting: PostId[] = [];
  private readonly running = new Set<Promise<void>>();
  /** Work after an upload (waiting to set a thumbnail): it holds no upload place. */
  private readonly following = new Set<Promise<void>>();

  /**
   * `upload` runs one Post and never throws. With `startsAtOnce` false (tests) nothing starts until
   * `run` is called.
   */
  constructor(
    private readonly upload: (postId: PostId) => Promise<void>,
    private readonly startsAtOnce = true,
  ) {}

  /** Puts a Post at the end of the line. */
  add(postId: PostId): void {
    this.waiting.push(postId);
    if (this.startsAtOnce) this.startWaiting();
  }

  /** Runs `work` (which never throws) beside the uploads, without taking a place. */
  follow(work: () => Promise<void>): void {
    const job: Promise<void> = work().finally(() => this.following.delete(job));
    this.following.add(job);
  }

  /** Runs the line, and the work that follows the uploads, until both are done. */
  async run(): Promise<void> {
    for (;;) {
      this.startWaiting();
      if (this.running.size === 0 && this.following.size === 0) return;
      await Promise.race([...this.running, ...this.following]);
    }
  }

  private startWaiting(): void {
    while (this.running.size < MAX_RUNNING_COUNT && this.waiting.length > 0) {
      const job: Promise<void> = this.upload(this.waiting.shift()!).finally(() => {
        this.running.delete(job);
        if (this.startsAtOnce) this.startWaiting();
      });
      this.running.add(job);
    }
  }
}
