// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Everything a posting test needs: a signed-in caller, a fake YouTube with two channels, and shortcuts. */
import { vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { createSignedInCaller, type ApiCaller } from "./api-client";
import { createFakeEnv, type FakeEnv } from "./fake-env";
import { createFakeNetwork, type FakeNetwork } from "./fake-network";
import { createFakeYouTube, YOUTUBE_START_UPLOAD, type FakeYouTube } from "./fake-youtube";

/** What a test may set on a posted video. */
export interface VideoPostInput {
  text?: string;
  title?: string;
  schedule?: { kind: "now" } | { kind: "draft" } | { kind: "at"; at: number };
  mediaIds?: string[];
}

/** A ready test world. Call `vi.unstubAllGlobals()` after each test. */
export interface PostingHarness {
  env: FakeEnv;
  network: FakeNetwork;
  call: ApiCaller;
  youtube: FakeYouTube;
  /** Saves the Google Cloud app and signs in once: every channel of the fake becomes an Account. */
  connectYouTube(): Promise<AccountSummary[]>;
  /** Uploads a small video. */
  uploadVideo(sizeBytes?: number): Promise<Media>;
  /** Posts a freshly uploaded video (unless mediaIds are given) to these channels, now unless scheduled otherwise. */
  postVideo(accounts: AccountSummary[], input?: VideoPostInput): Promise<{ status: number; body: PostDetail }>;
  readPost(id: string): Promise<PostDetail>;
  /** Upload sessions started at YouTube: one per video sent. */
  countUploadStarts(): number;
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
  const youtube = createFakeYouTube();
  for (const [route, handler] of Object.entries(youtube.routes)) network.on(route, handler);
  const uploadVideo = async (sizeBytes = 4096) =>
    (await call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": "video/mp4", "content-length": String(sizeBytes), "x-filename": "rye.mp4" })).body;
  return {
    env,
    network,
    call,
    youtube,
    async connectYouTube() {
      await call("PUT", "/api/connectors/youtube/app", { values: { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secret", publishingStatus: "In production" } });
      const { body } = await call<{ redirectUrl: string }>("POST", "/api/connectors/youtube/connect", {});
      await call("GET", `/oauth/youtube/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
      return (await call<AccountSummary[]>("GET", "/api/accounts")).body.filter((a) => a.connectorId === "youtube");
    },
    uploadVideo,
    async postVideo(accounts, input = {}) {
      const mediaIds = input.mediaIds ?? [(await uploadVideo()).id];
      return call<PostDetail>("POST", "/api/posts", {
        text: input.text ?? "How we shape rye",
        mediaIds,
        accountIds: accounts.map((a) => a.id),
        optionsByConnector: { youtube: { title: input.title ?? "Rye day" } },
        schedule: input.schedule ?? { kind: "now" },
      });
    },
    async readPost(id) {
      return (await call<PostDetail>("GET", `/api/posts/${id}`)).body;
    },
    async signInAgain() {
      signedInCall = await createSignedInCaller(env, network);
    },
    countUploadStarts() {
      return network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_START_UPLOAD).length;
    },
  };
}
