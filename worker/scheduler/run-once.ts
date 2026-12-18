// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The never-post-twice guard for networks that can't be asked whether a post already exists: a call
 * is marked as started in the Delivery's own storage before it is sent, and its answer saved after.
 * A Step repeated after a crash gets the saved answer, or, if the crash came mid-call, an error that
 * asks the user to check, never a second send.
 */
import type { JsonValue } from "../../shared/domain";
import { ConnectorError, type RunOnce } from "../connector";

/** A guarded call as stored: started, or finished with its answer. */
export type GuardedCall = { isFinished: false } | { isFinished: true; value: JsonValue };

/** Where guarded calls are kept: the Delivery's own storage, emptied when it is armed again (Retry). */
export interface GuardedCallStore {
  load(key: string): Promise<GuardedCall | undefined>;
  save(key: string, call: GuardedCall): Promise<void>;
  clear(key: string): Promise<void>;
}

/** Builds the Step context's runOnce over a store. */
export function createRunOnce(store: GuardedCallStore, connectorName: string): RunOnce {
  return async <T extends JsonValue>(key: string, call: () => Promise<T>): Promise<T> => {
    const unconfirmed = (why: string) =>
      new ConnectorError(`${why}, so it may already be posted. Check ${connectorName} before you retry, so it isn't posted twice.`);
    const saved = await store.load(key);
    if (saved?.isFinished) return saved.value as T;
    if (saved) throw unconfirmed(`yt-mcp stopped while sending this to ${connectorName}`);
    await store.save(key, { isFinished: false });
    let value: T;
    try {
      value = await call();
    } catch (error) {
      // A ConnectorError means the network answered and nothing was posted: the call may be made again.
      if (error instanceof ConnectorError) {
        await store.clear(key);
        throw error;
      }
      // Anything else (a lost connection) leaves the outcome unknown: final, never sent again by itself.
      throw unconfirmed(`${connectorName} didn't confirm the post (${error instanceof Error ? error.message : String(error)})`);
    }
    await store.save(key, { isFinished: true, value });
    return value;
  };
}

/** A store in memory, for tests and contexts outside a Delivery. */
export function createMemoryCallStore(): GuardedCallStore {
  const calls = new Map<string, GuardedCall>();
  return {
    load: async (key) => calls.get(key),
    save: async (key, call) => void calls.set(key, call),
    clear: async (key) => void calls.delete(key),
  };
}
