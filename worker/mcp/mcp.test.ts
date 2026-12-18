// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The MCP server through the Worker (seam 1): a client holding MCP_KEY lists the Channels it may post to
// and uploads media through a single-use URL, and its Activity entries name it by its User-Agent.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ChannelSummary, Page } from "../../shared/api";
import type { Media } from "../../shared/domain";
import worker from "../index";
import { ORIGIN } from "../testing/api-client";
import { createFakeContext, TEST_MCP_KEY } from "../testing/fake-env";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import type { McpChannel, McpResults } from "./tools";

/** The User-Agent the test client sends, and the client name Activity takes from it. */
const USER_AGENT = "claude-code/2.1.0 (cli)";
const CLIENT_NAME = "claude-code/2.1.0";

type Upload = McpResults["create_media_upload"];

let world: PostingHarness;
let channels: ChannelSummary[];
let channel: ChannelSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  channels = await world.connectYouTube();
  channel = channels[0]!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A request to the Worker as a client would send it. */
async function send(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), world.env, createFakeContext());
}

/** An MCP client sending MCP_KEY and this User-Agent, talking to the Worker in-process. */
async function connectMcp(userAgent = USER_AGENT): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: async (input, init) => worker.fetch(new Request(input, init), world.env, createFakeContext()),
    requestInit: { headers: { authorization: `Bearer ${TEST_MCP_KEY}`, "user-agent": userAgent } },
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function callTool<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; value: T | string }> {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = result.content[0]?.text ?? "";
  return { isError: result.isError === true, value: result.isError ? text : (JSON.parse(text) as T) };
}

/** list_channels' Channels. */
async function listMcpChannels(client: Client): Promise<McpChannel[]> {
  return (await callTool<McpChannel[]>(client, "list_channels")).value as McpChannel[];
}

/** A create_media_upload URL for this many bytes. */
async function createUpload(client: Client, sizeBytes: number, contentType = "video/mp4", filename = "rye.mp4"): Promise<Upload> {
  return (await callTool<Upload>(client, "create_media_upload", { filename, contentType, sizeBytes })).value as Upload;
}

/** PUTs these bytes to an upload URL. */
async function putUpload(upload: Upload, body: BodyInit, url = upload.uploadUrl, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(new Request(url, { method: "PUT", headers: { ...upload.headers, ...headers }, body }), world.env, createFakeContext());
}

/** Changes a Channel in the dashboard. */
async function patchChannel(id: string, body: unknown): Promise<unknown> {
  return world.call("PATCH", `/api/channels/${id}`, body);
}

/** One JSON-RPC request to /mcp with this Authorization header (none when null). */
function postMcp(authorization: string | null, body: unknown): Promise<Response> {
  return send("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization === null ? {} : { authorization }) },
    body: JSON.stringify(body),
  });
}

describe("the MCP key", () => {
  const UPLOAD_CALL = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_media_upload", arguments: { filename: "a.png", contentType: "image/png", sizeBytes: 4 } } };

  it.each([
    ["no key", null],
    ["a wrong key", "Bearer not-the-key"],
    ["a key that isn't Bearer", `Basic ${TEST_MCP_KEY}`],
  ])("refuses %s and runs no tool", async (_case, authorization) => {
    const response = await postMcp(authorization, UPLOAD_CALL);
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");

    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");
    expect(body.items.filter((e) => e.via === "mcp")).toEqual([]);
  });

  it("lists exactly the four tools for a client with the key", async () => {
    const client = await connectMcp();

    const tools = (await client.listTools()).tools.map((t) => t.name);

    expect(tools.sort()).toEqual(["create_media_upload", "list_channels", "list_posted_media", "post_media"]);
  });
});

describe("list_channels", () => {
  it("lists every unpaused Channel by id and name", async () => {
    const client = await connectMcp();

    const listed = await listMcpChannels(client);

    expect(listed.map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      channels.map((c) => ({ id: c.id, name: c.label })).sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it("leaves out a paused Channel, and lists it again once resumed", async () => {
    const client = await connectMcp();

    await patchChannel(channel.id, { isPaused: true });
    const whilePaused = (await listMcpChannels(client)).map((c) => c.id);
    await patchChannel(channel.id, { isPaused: false });
    const resumed = (await listMcpChannels(client)).map((c) => c.id);

    expect(whilePaused).not.toContain(channel.id);
    expect(whilePaused).toHaveLength(channels.length - 1);
    expect(resumed).toContain(channel.id);
  });

  it("asks only for the title by default, with YouTube's 100-character limit", async () => {
    const client = await connectMcp();

    const listed = await listMcpChannels(client);

    for (const c of listed) {
      expect(Object.keys(c.fields)).toEqual(["title"]);
      expect(c.fields.title).toMatchObject({ type: "string", maxLength: 100 });
    }
  });

  it("lists exactly each Channel's own mandatory fields, with their limits", async () => {
    const other = channels[1]!;
    await patchChannel(channel.id, { fieldSettings: { mandatory: ["title", "tags", "description"], defaults: {} } });
    const client = await connectMcp();

    const listed = await listMcpChannels(client);
    const fieldsOf = (id: string) => listed.find((c) => c.id === id)!.fields;

    expect(Object.keys(fieldsOf(channel.id)).sort()).toEqual(["description", "tags", "title"]);
    expect(fieldsOf(channel.id)).toMatchObject({ title: { maxLength: 100 }, tags: { maxLength: 500 }, description: { maxLength: 5000 } });
    expect(Object.keys(fieldsOf(other.id))).toEqual(["title"]);
  });

  it("lists a Channel reached by two sign-ins once", async () => {
    await world.connectYouTube();
    const client = await connectMcp();

    const ids = (await listMcpChannels(client)).map((c) => c.id);
    const connections = await world.env.DB.prepare("SELECT COUNT(*) AS n FROM connections").first<{ n: number }>();

    expect(connections?.n).toBe(2);
    expect(ids.sort()).toEqual(channels.map((c) => c.id).sort());
  });
});

describe("create_media_upload", () => {
  it("accepts a video over 100 MB and stores what is PUT to the URL", async () => {
    const client = await connectMcp();
    const sizeBytes = 150 * 1024 * 1024;

    const upload = await createUpload(client, sizeBytes);
    const response = await putUpload(upload, new Uint8Array(sizeBytes));
    const row = await world.env.DB.prepare("SELECT size_bytes FROM media WHERE id = ?").bind(upload.mediaId).first<{ size_bytes: number }>();

    expect(response.status).toBe(200);
    expect(((await response.json()) as Media).sizeBytes).toBe(sizeBytes);
    expect(row?.size_bytes).toBe(sizeBytes);
  });

  it("makes the URL single-use, and refuses one whose size was changed", async () => {
    const client = await connectMcp();
    const bytes = new Uint8Array(2048).fill(1);

    const upload = await createUpload(client, bytes.length);
    const first = await putUpload(upload, bytes);
    const again = await putUpload(upload, bytes);
    const forged = await putUpload(upload, bytes, upload.uploadUrl.replace("size=2048", "size=99"));

    expect(first.status).toBe(200);
    expect(again.status).toBe(409);
    expect(forged.status).toBe(400);
  });

  it("refuses an expired URL", async () => {
    const client = await connectMcp();
    const bytes = new Uint8Array(16);
    const upload = await createUpload(client, bytes.length);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(upload.expiresAt + 1);
    const response = await putUpload(upload, bytes);

    expect(response.status).toBe(400);
    expect(await world.env.DB.prepare("SELECT id FROM media WHERE id = ?").bind(upload.mediaId).first()).toBeNull();
  });
});

describe("post_media", () => {
  /** post_media's answer for this Channel and these fields, with a fresh upload. */
  async function postMedia(channelId: string, fields: Record<string, unknown>) {
    return callTool<McpResults["post_media"]>(await connectMcp(), "post_media", { mediaId: (await world.uploadVideo()).id, channelId, fields });
  }

  it("answers at once with the post id and uploading", async () => {
    const answer = await postMedia(channel.id, { title: "Rye day" });

    expect(answer).toEqual({ isError: false, value: { postId: expect.any(String), status: "uploading" } });
    expect(world.countUploadStarts()).toBe(0);
  });

  it("answers the same Channel not found for an unknown Channel and a paused one", async () => {
    await patchChannel(channel.id, { isPaused: true });

    const unknown = await postMedia("ch_nope", { title: "Rye day" });
    const paused = await postMedia(channel.id, { title: "Rye day" });

    expect(unknown).toEqual({ isError: true, value: expect.stringContaining("Channel not found") });
    expect(paused).toEqual(unknown);
  });

  it("names a missing mandatory field, and a field that isn't mandatory", async () => {
    await patchChannel(channel.id, { fieldSettings: { mandatory: ["title", "tags"], defaults: {} } });

    const missing = await postMedia(channel.id, { title: "Rye day" });
    const extra = await postMedia(channel.id, { title: "Rye day", tags: "rye", privacy: "private" });

    expect(missing).toEqual({ isError: true, value: expect.stringContaining("missing tags") });
    expect(extra).toEqual({ isError: true, value: expect.stringContaining("not asked for privacy") });
  });

  it("refuses a field that breaks YouTube's rules, naming it", async () => {
    const answer = await postMedia(channel.id, { title: "a".repeat(101) });

    expect(answer).toEqual({ isError: true, value: expect.stringMatching(/^title: .*100 characters/) });
  });

  it("stores nothing for a refused post", async () => {
    await postMedia(channel.id, {});

    expect((await world.call<Page<unknown>>("GET", "/api/posts")).body.items).toEqual([]);
  });
});

describe("list_posted_media", () => {
  type Listed = McpResults["list_posted_media"];

  /** list_posted_media's page for these arguments. */
  async function listPosted(args: Record<string, unknown> = {}): Promise<Listed> {
    const answer = await callTool<Listed>(await connectMcp(), "list_posted_media", args);
    expect(answer.isError).toBe(false);
    return answer.value as Listed;
  }

  it("pages through every Post once, newest first, and filters by Channel", async () => {
    const first = await world.postVideo(channel, { fields: { title: "One" } });
    const second = await world.postVideo(channels[1]!, { fields: { title: "Two" } });
    const third = await world.postVideo(channel, { fields: { title: "Three" } });

    const page1 = await listPosted({ limit: 2 });
    const page2 = await listPosted({ limit: 2, cursor: page1.nextCursor });
    const onChannel = await listPosted({ channelId: channel.id });

    expect([...page1.items, ...page2.items].map((p) => p.id)).toEqual([third.post.id, second.post.id, first.post.id]);
    expect(page2.nextCursor).toBeNull();
    expect(onChannel.items.map((p) => p.title)).toEqual(["Three", "One"]);
    expect(onChannel.items[0]).toMatchObject({ channelId: channel.id, channelLabel: channel.label, status: "uploading" });
  });

  it("gives the YouTube video id and link once done", async () => {
    await world.postVideo(channel);
    await world.env.POST.runAlarms();

    const [post] = (await listPosted()).items;

    expect(post).toMatchObject({ status: "done", videoId: expect.any(String), url: expect.stringContaining("youtu") });
  });

  it("hides a paused Channel's Posts, which the dashboard still shows", async () => {
    const hidden = await world.postVideo(channel, { fields: { title: "Hidden" } });
    const shown = await world.postVideo(channels[1]!, { fields: { title: "Shown" } });
    await patchChannel(channel.id, { isPaused: true });

    const listed = await listPosted();
    const pausedOnly = await listPosted({ channelId: channel.id });
    const dashboard = await world.call<Page<{ id: string }>>("GET", "/api/posts");

    expect(listed.items.map((p) => p.id)).toEqual([shown.post.id]);
    expect(pausedOnly.items).toEqual([]);
    expect(dashboard.body.items.map((p) => p.id)).toEqual([shown.post.id, hidden.post.id]);
  });

  it("shows a failed Post's error, and the dashboard's retry starts a new attempt", async () => {
    world.network.on(YOUTUBE_START_UPLOAD, async () =>
      Response.json({ error: { code: 400, message: "The video title is invalid.", errors: [{ reason: "invalidTitle" }] } }, { status: 400 }),
    );
    const { post } = await world.postVideo(channel);
    await world.env.POST.runAlarms();

    const [failed] = (await listPosted()).items;
    const detail = await world.call<{ post: { error: { message: string } } }>("GET", `/api/posts/${post.id}`);
    world.network.on(YOUTUBE_START_UPLOAD, world.youtube.routes[YOUTUBE_START_UPLOAD]!);
    const retry = await world.call<{ post: { status: string } }>("POST", `/api/posts/${post.id}/retry`);
    await world.env.POST.runAlarms();
    const [done] = (await listPosted()).items;

    expect(failed).toMatchObject({ status: "failed", error: { message: expect.stringContaining("title is invalid") } });
    expect(detail.body.post.error.message).toContain("title is invalid");
    expect(retry.body.post.status).toBe("uploading");
    expect(done).toMatchObject({ id: post.id, status: "done", attemptCount: 2 });
  });
});

describe("Activity", () => {
  /** The entries that came through MCP, oldest first. */
  async function readMcpActivity(): Promise<ActivityEntry[]> {
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");
    return body.items.filter((e) => e.via === "mcp").reverse();
  }

  it("records nothing for read-only tools", async () => {
    const client = await connectMcp();

    await callTool(client, "list_channels");

    expect(await readMcpActivity()).toEqual([]);
  });

  it("attributes an upload through the upload URL to the client that asked for it", async () => {
    const client = await connectMcp();

    const upload = await createUpload(client, 2048, "image/png", "loaf.png");
    const response = await putUpload(upload, new Uint8Array(2048).fill(1), upload.uploadUrl, { "cf-connecting-ip": "198.51.100.4" });

    expect(response.status).toBe(200);
    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({ action: "media_upload", via: "mcp", clientId: CLIENT_NAME, clientName: CLIENT_NAME, target: { kind: "media", id: upload.mediaId, label: null }, detail: { type: "image/png", sizeBytes: 2048 }, ip: "198.51.100.4", outcome: "ok" }),
    ]);
  });

  it("refuses an upload URL whose client was changed", async () => {
    const client = await connectMcp();
    const upload = await createUpload(client, 4, "image/png", "a.png");
    const url = upload.uploadUrl.replace(encodeURIComponent(CLIENT_NAME), "someone-else");

    const response = await putUpload(upload, new Uint8Array(4), url);

    expect(url).not.toBe(upload.uploadUrl);
    expect(response.status).toBe(400);
  });
});
