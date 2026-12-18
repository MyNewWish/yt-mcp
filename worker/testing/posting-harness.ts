// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Everything a posting test needs: a signed-in caller, a fake Bluesky, and shortcuts. */
import { vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import { createSignedInCaller, type ApiCaller } from "./api-client";
import { answerBluesky, BLUESKY_APP_PASSWORD, BLUESKY_CREATE_RECORD, type FakeBluesky } from "./fake-bluesky";
import { createFakeEnv, type FakeEnv } from "./fake-env";
import { createFakeNetwork, type FakeNetwork } from "./fake-network";

/** A ready test world. Call `vi.unstubAllGlobals()` after each test. */
export interface PostingHarness {
  env: FakeEnv;
  network: FakeNetwork;
  call: ApiCaller;
  bluesky: FakeBluesky;
  connectBluesky(handle: string): Promise<AccountSummary>;
  readPost(id: string): Promise<PostDetail>;
  countBlueskyCreates(): number;
  /** Signs in again, for tests that move the clock past a sign-in's 30 days. */
  signInAgain(): Promise<void>;
}

/** Builds the world: fetch is stubbed with the fake network until `vi.unstubAllGlobals()`. */
export async function createPostingHarness(): Promise<PostingHarness> {
  const network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  const env = createFakeEnv();
  let signedInCall = await createSignedInCaller(env, network);
  const call: ApiCaller = (method, path, body, extraHeaders) => signedInCall(method, path, body, extraHeaders);
  const bluesky = answerBluesky(network);
  return {
    env,
    network,
    call,
    bluesky,
    async connectBluesky(handle) {
      const { body } = await call<{ accounts: AccountSummary[] }>("POST", "/api/providers/bluesky/connect", {
        values: { identifier: handle, appPassword: BLUESKY_APP_PASSWORD },
      });
      return body.accounts[0]!;
    },
    async readPost(id) {
      return (await call<PostDetail>("GET", `/api/posts/${id}`)).body;
    },
    async signInAgain() {
      signedInCall = await createSignedInCaller(env, network);
    },
    countBlueskyCreates() {
      return network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === BLUESKY_CREATE_RECORD).length;
    },
  };
}
