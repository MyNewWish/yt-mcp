// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Everything a posting test needs: a dashboard caller, a fake YouTube with two channels, and shortcuts. */
import { vi } from "vitest";
import type { ChannelSummary, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import worker from "../index";
import { createDashboardCaller, ORIGIN, type ApiCaller } from "./api-client";
import { createFakeContext, createFakeEnv, TEST_MCP_KEY, type FakeEnv } from "./fake-env";
import { createFakeNetwork, type FakeNetwork } from "./fake-network";
import { createFakeYouTube, YOUTUBE_START_UPLOAD, type FakeYouTube } from "./fake-youtube";

/** What a test may set on a posted video; by default a fresh upload titled "Rye day". */
export interface VideoPostInput {
  mediaId?: string;
  /** Exactly the Channel's mandatory fields; { title } by default. */
  fields?: Record<string, unknown>;
}

/** An MCP tool's answer: its JSON result, or the error text the agent sees. */
export type ToolAnswer<T> = { isError: false; value: T } | { isError: true; value: string };

/** A ready test world. Call `vi.unstubAllGlobals()` after each test. */
export interface PostingHarness {
  env: FakeEnv;
  network: FakeNetwork;
  call: ApiCaller;
  youtube: FakeYouTube;
  /** Saves the Google Cloud app and signs in once: every channel of the fake becomes a Channel. */
  connectYouTube(): Promise<ChannelSummary[]>;
  /** Uploads a small video. */
  uploadVideo(sizeBytes?: number): Promise<Media>;
  /** Calls an MCP tool as Claude Code would, with the MCP key. */
  callTool<T>(name: string, args: Record<string, unknown>): Promise<ToolAnswer<T>>;
  /** Posts a video to one Channel through post_media; fails the test if it's refused. */
  postVideo(channel: ChannelSummary, input?: VideoPostInput): Promise<PostDetail>;
  readPost(id: string): Promise<PostDetail>;
  /** Upload sessions started at YouTube: one per video sent. */
  countUploadStarts(): number;
}

/** Builds the world: fetch is stubbed with the fake network until `vi.unstubAllGlobals()`. */
export async function createPostingHarness(): Promise<PostingHarness> {
  const network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  const env = createFakeEnv();
  const call = createDashboardCaller(env);
  const youtube = createFakeYouTube();
  for (const [route, handler] of Object.entries(youtube.routes)) network.on(route, handler);
  const callTool = async <T,>(name: string, args: Record<string, unknown>): Promise<ToolAnswer<T>> => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${TEST_MCP_KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "claude-code/2.1.0 (cli)" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
      env,
      createFakeContext(),
    );
    const text = await response.text();
    const json = JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!) as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
    if (!json.result) return { isError: true, value: json.error?.message ?? text };
    const body = json.result.content[0]?.text ?? "";
    return json.result.isError ? { isError: true, value: body } : { isError: false, value: JSON.parse(body) as T };
  };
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
      return (await call<ChannelSummary[]>("GET", "/api/channels")).body.filter((a) => a.connectorId === "youtube");
    },
    uploadVideo,
    callTool,
    async postVideo(channel, input = {}) {
      const mediaId = input.mediaId ?? (await uploadVideo()).id;
      const answer = await callTool<{ postId: string }>("post_media", { mediaId, channelId: channel.id, fields: input.fields ?? { title: "Rye day" } });
      if (answer.isError || !("postId" in answer.value)) throw new Error(`post_media refused: ${JSON.stringify(answer.value)}`);
      return (await call<PostDetail>("GET", `/api/posts/${answer.value.postId}`)).body;
    },
    async readPost(id) {
      return (await call<PostDetail>("GET", `/api/posts/${id}`)).body;
    },
    countUploadStarts() {
      return network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_START_UPLOAD).length;
    },
  };
}
