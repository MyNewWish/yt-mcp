// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The MCP server through the Worker (seam 1): a client holding MCP_KEY schedules posts with the tools,
// and its Activity entries name it by its User-Agent.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ActivityEntry, Page, PostDetail } from "../../shared/api";
import worker from "../index";
import { ORIGIN } from "../testing/api-client";
import { createFakeContext, TEST_MCP_KEY } from "../testing/fake-env";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

/** The User-Agent the test client sends, and the client name Activity takes from it. */
const USER_AGENT = "claude-code/2.1.0 (cli)";
const CLIENT_NAME = "claude-code/2.1.0";

let world: PostingHarness;
let channels: ChannelSummary[];
let channel: ChannelSummary;
const YOUTUBE_OPTIONS = { youtube: { title: "Rye day" } };

beforeEach(async () => {
  world = await createPostingHarness();
  channels = await world.connectYouTube();
  channel = channels[0]!;
});

/** A video uploaded in the dashboard, for a post YouTube will take. */
async function uploadVideoId(): Promise<string> {
  return (await world.uploadVideo()).id;
}
afterEach(() => vi.unstubAllGlobals());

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

/** One JSON-RPC request to /mcp with this Authorization header (none when null). */
function postMcp(authorization: string | null, body: unknown): Promise<Response> {
  return send("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization === null ? {} : { authorization }) },
    body: JSON.stringify(body),
  });
}

describe("the MCP key", () => {
  const DELETE_CALL = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_post", arguments: { postId: "post_gone" } } };

  it.each([
    ["no key", null],
    ["a wrong key", "Bearer not-the-key"],
    ["a key that isn't Bearer", `Basic ${TEST_MCP_KEY}`],
  ])("refuses %s and runs no tool", async (_case, authorization) => {
    const response = await postMcp(authorization, DELETE_CALL);
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");

    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");
    expect(body.items.filter((e) => e.via === "mcp")).toEqual([]);
  });

  it("lists the tools for a client with the key", async () => {
    const client = await connectMcp();

    const tools = (await client.listTools()).tools.map((t) => t.name);

    expect(tools).toEqual(expect.arrayContaining(["list_channels", "create_post", "create_media_upload"]));
  });
});

describe("the tools", () => {
  it("lets a client with the key schedule a post the dashboard then shows", async () => {
    const client = await connectMcp();

    const tools = (await client.listTools()).tools.map((t) => t.name);
    const listed = await callTool<ChannelSummary[]>(client, "list_channels");
    // Tomorrow at 09:00 in UTC+01:00, written as an agent would.
    const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) + "T09:00:00+01:00";
    const created = await callTool<PostDetail>(client, "create_post", {
      text: "Rye from an agent",
      channelIds: [channel.id],
      mediaIds: [await uploadVideoId()],
      optionsByConnector: YOUTUBE_OPTIONS,
      schedule: { kind: "at", at },
    });
    const post = created.value as PostDetail;
    const seen = await world.readPost(post.post.id);

    expect(tools).toContain("create_post");
    expect((listed.value as ChannelSummary[]).map((a) => a.id).sort()).toEqual(channels.map((c) => c.id).sort());
    expect(seen.post).toMatchObject({ status: "scheduled", scheduledAt: Date.parse(at) });
    expect(seen.events.map((e) => e.message)).toContain("Created from an MCP client");
  });

  it("publishes once for a repeated idempotency key", async () => {
    const client = await connectMcp();
    const input = { text: "Once only", channelIds: [channel.id], mediaIds: [await uploadVideoId()], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" }, idempotencyKey: "agent-42" };

    const first = await callTool<PostDetail>(client, "create_post", input);
    const second = await callTool<PostDetail>(client, "create_post", input);
    await world.env.DELIVERY.runAlarms();

    expect((second.value as PostDetail).post.id).toBe((first.value as PostDetail).post.id);
    expect(world.countUploadStarts()).toBe(1);
  });

  it("explains refusals the agent can fix, and frees the key for the fixed call", async () => {
    const client = await connectMcp();

    const mediaIds = [await uploadVideoId()];

    const refused = await callTool(client, "create_post", { text: "x".repeat(5001), channelIds: [channel.id], mediaIds, optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" }, idempotencyKey: "k" });
    const fixed = await callTool<PostDetail>(client, "create_post", { text: "Rye", channelIds: [channel.id], mediaIds, optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" }, idempotencyKey: "k" });

    expect(refused).toMatchObject({ isError: true, value: expect.stringContaining("5,000") });
    expect(fixed.isError).toBe(false);
  });

  it("sends the agent to the dashboard when a channel must be reconnected", async () => {
    await world.env.DB.prepare("UPDATE connections SET status = 'needs_reconnect'").run();
    const client = await connectMcp();

    const result = await callTool(client, "create_post", { text: "Hi", channelIds: [channel.id], mediaIds: [await uploadVideoId()], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" } });

    expect(result.value).toMatchObject({ needsBrowser: true, url: `${ORIGIN}/channels` });
  });

  it("uploads media through a single-use URL and posts it", async () => {
    const client = await connectMcp();
    const bytes = new Uint8Array(2048).fill(1);

    const upload = (await callTool<{ mediaId: string; uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "rye.mp4", contentType: "video/mp4", sizeBytes: bytes.length })).value as {
      mediaId: string;
      uploadUrl: string;
      headers: Record<string, string>;
    };
    const put = () => worker.fetch(new Request(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: bytes }), world.env, createFakeContext());
    const first = await put();
    const again = await put();
    const forged = await worker.fetch(new Request(upload.uploadUrl.replace("size=2048", "size=99"), { method: "PUT", headers: upload.headers, body: bytes }), world.env, createFakeContext());
    const created = await callTool<PostDetail>(client, "create_post", { text: "Fresh loaf", channelIds: [channel.id], mediaIds: [upload.mediaId], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "draft" } });

    expect(first.status).toBe(200);
    expect(again.status).toBe(409);
    expect(forged.status).toBe(400);
    expect((created.value as PostDetail).media.map((m) => m.id)).toEqual([upload.mediaId]);
  });
});

describe("Activity", () => {
  /** The entries that came through MCP, oldest first. */
  async function readMcpActivity(): Promise<ActivityEntry[]> {
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");
    return body.items.filter((e) => e.via === "mcp").reverse();
  }

  it("records a state-changing tool call under the client its User-Agent names", async () => {
    const client = await connectMcp();

    const created = await callTool<PostDetail>(client, "create_post", { text: "Rye", channelIds: [channel.id], schedule: { kind: "draft" } });
    const entries = await readMcpActivity();

    expect(entries).toEqual([
      expect.objectContaining({
        action: "post_create",
        via: "mcp",
        clientId: CLIENT_NAME,
        clientName: CLIENT_NAME,
        target: { kind: "post", id: (created.value as PostDetail).post.id, label: null },
        detail: { mode: "draft", channelIds: [channel.id] },
        outcome: "ok",
      }),
    ]);
  });

  it("records a replayed create_post with the same idempotency key once", async () => {
    const client = await connectMcp();
    const input = { text: "Rye", channelIds: [channel.id], schedule: { kind: "draft" }, idempotencyKey: "rye-1" };

    const first = await callTool<PostDetail>(client, "create_post", input);
    const replay = await callTool<PostDetail>(client, "create_post", input);

    expect((replay.value as PostDetail).post.id).toBe((first.value as PostDetail).post.id);
    expect((await readMcpActivity()).map((e) => e.action)).toEqual(["post_create"]);
  });

  it("records a retry with the retried Delivery ids, as the dashboard does", async () => {
    world.network.on(YOUTUBE_START_UPLOAD, () => Response.json({ error: { code: 400, message: "Invalid video", errors: [{ reason: "invalidVideoMetadata", message: "Invalid video" }] } }, { status: 400 }));
    const { body: failed } = await world.postVideo([channel]);
    await world.env.DELIVERY.runAlarms({ until: Date.now() + 60_000 });
    world.network.on(YOUTUBE_START_UPLOAD, world.youtube.routes[YOUTUBE_START_UPLOAD]!);
    const client = await connectMcp();

    await callTool(client, "retry_delivery", { postId: failed.post.id });

    expect(await readMcpActivity()).toEqual([expect.objectContaining({ action: "post_retry", detail: { deliveryIds: failed.deliveries.map((d) => d.id) } })]);
  });

  it("records nothing for read-only tools", async () => {
    const client = await connectMcp();

    await callTool(client, "list_connectors");
    await callTool(client, "list_channels");
    await callTool(client, "get_limits");
    await callTool(client, "list_posts");

    expect(await readMcpActivity()).toEqual([]);
  });

  it("records a refused change as failed, with the reason the agent was given", async () => {
    const client = await connectMcp("cursor/1.4 (darwin)");

    const refused = await callTool(client, "create_post", { text: "x".repeat(5001), channelIds: [channel.id], mediaIds: [await uploadVideoId()], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" } });
    const missing = await callTool(client, "delete_post", { postId: "post_gone" });

    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({ action: "post_create", clientId: "cursor/1.4", clientName: "cursor/1.4", target: { kind: "post", id: null, label: null }, detail: { mode: "now", channelIds: [channel.id] }, outcome: "failed", failure: refused.value }),
      expect.objectContaining({ action: "post_delete", target: { kind: "post", id: "post_gone", label: null }, outcome: "failed", failure: missing.value }),
    ]);
    expect(refused.value).toContain("5,000");
  });

  it("records a change that needs the dashboard as failed, with what the agent was told", async () => {
    await world.env.DB.prepare("UPDATE connections SET status = 'needs_reconnect'").run();
    const client = await connectMcp();

    const result = await callTool<{ message: string }>(client, "create_post", { text: "Hi", channelIds: [channel.id], mediaIds: [await uploadVideoId()], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" } });

    expect(await readMcpActivity()).toEqual([expect.objectContaining({ action: "post_create", outcome: "failed", failure: (result.value as { message: string }).message })]);
  });

  /** One call of each state-changing tool, and the action it must record. */
  const STATE_CHANGING_CALLS: Record<string, { action: ActivityEntry["action"]; call(client: Client): Promise<string> }> = {
    create_post: {
      action: "post_create",
      call: async (client) => ((await callTool<PostDetail>(client, "create_post", { text: "Rye", channelIds: [channel.id], schedule: { kind: "draft" } })).value as PostDetail).post.id,
    },
    update_post: {
      action: "post_update",
      call: async (client) => {
        const postId = await draftPost();
        await callTool(client, "update_post", { postId, text: "Rye, edited" });
        return postId;
      },
    },
    delete_post: {
      action: "post_delete",
      call: async (client) => {
        const postId = await draftPost();
        await callTool(client, "delete_post", { postId });
        return postId;
      },
    },
    retry_delivery: {
      action: "post_retry",
      call: async (client) => {
        const postId = await draftPost();
        await callTool(client, "retry_delivery", { postId });
        return postId;
      },
    },
    // Its entry is written when the file arrives at the upload URL.
    create_media_upload: {
      action: "media_upload",
      call: async (client) => (await uploadMedia(client)).mediaId,
    },
  };

  /** A draft made in the dashboard, so it records no MCP entry. */
  async function draftPost(): Promise<string> {
    return (await world.call<PostDetail>("POST", "/api/posts", { text: "Rye", channelIds: [channel.id], schedule: { kind: "draft" } })).body.post.id;
  }

  async function uploadMedia(client: Client): Promise<{ mediaId: string; response: Response }> {
    const bytes = new Uint8Array(2048).fill(1);
    const upload = (await callTool<{ mediaId: string; uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: bytes.length }))
      .value as { mediaId: string; uploadUrl: string; headers: Record<string, string> };
    const response = await worker.fetch(new Request(upload.uploadUrl, { method: "PUT", headers: { ...upload.headers, "cf-connecting-ip": "198.51.100.4" }, body: bytes }), world.env, createFakeContext());
    return { mediaId: upload.mediaId, response };
  }

  it("records exactly one entry for every tool that isn't read-only", async () => {
    const client = await connectMcp();
    const stateChanging = (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);

    expect(Object.keys(STATE_CHANGING_CALLS).sort()).toEqual(stateChanging.sort());
    for (const name of stateChanging) {
      const before = (await readMcpActivity()).length;
      const targetId = await STATE_CHANGING_CALLS[name]!.call(client);
      const added = (await readMcpActivity()).slice(before);

      expect(added, name).toEqual([expect.objectContaining({ action: STATE_CHANGING_CALLS[name]!.action, target: expect.objectContaining({ id: targetId }), via: "mcp", clientId: CLIENT_NAME, clientName: CLIENT_NAME })]);
    }
  });

  it("attributes an upload through the upload URL to the client that asked for it", async () => {
    const client = await connectMcp();

    const { mediaId, response } = await uploadMedia(client);

    expect(response.status).toBe(200);
    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({ action: "media_upload", via: "mcp", clientId: CLIENT_NAME, clientName: CLIENT_NAME, target: { kind: "media", id: mediaId, label: null }, detail: { type: "image/png", sizeBytes: 2048 }, ip: "198.51.100.4", outcome: "ok" }),
    ]);
  });

  it("refuses an upload URL whose client was changed", async () => {
    const client = await connectMcp();
    const upload = (await callTool<{ uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "a.png", contentType: "image/png", sizeBytes: 4 })).value as {
      uploadUrl: string;
      headers: Record<string, string>;
    };
    const url = upload.uploadUrl.replace(encodeURIComponent(CLIENT_NAME), "someone-else");

    const response = await worker.fetch(new Request(url, { method: "PUT", headers: upload.headers, body: new Uint8Array(4) }), world.env, createFakeContext());

    expect(url).not.toBe(upload.uploadUrl);
    expect(response.status).toBe(400);
  });
});
