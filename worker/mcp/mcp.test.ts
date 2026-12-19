// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The MCP server through the app (seam 1): a client registers, the owner approves it in the dashboard,
// and with its token it lists the Channels it may post to and uploads media through a single-use URL,
// until it is revoked or its email is no longer allowed. Activity names the client and the email.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ChannelSummary, McpClient, Page } from "../../shared/api";
import type { Media, PostId } from "../../shared/domain";
import { writeAllowedEmails } from "../auth/setup-store";
import { ORIGIN, OWNER_EMAIL } from "../testing/api-client";
import { fetchApp, listMediaFiles } from "../testing/fake-env";
import { YOUTUBE_INSERT } from "../testing/fake-youtube";
import { authorizeMcpClient, callMcpTool, decideConsent, MCP_REDIRECT_URI, postMcp, startMcpAuthorization } from "../testing/mcp-client";
import { runUpkeep } from "../testing/run-upkeep";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import type { McpChannel, McpResults } from "./tools";

/** The name the test client registers, and Activity shows. */
const CLIENT_NAME = "Claude Code";
const LIST_TOOLS = { jsonrpc: "2.0", id: 1, method: "tools/list" };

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

/** A request to the app as a client would send it. */
async function send(url: string, init: RequestInit = {}): Promise<Response> {
  return fetchApp(new Request(url, init), world.env);
}

/** An MCP client approved by the owner, talking to the app in-process with its token. */
async function connectMcp(accessToken?: string): Promise<Client> {
  const token = accessToken ?? (await authorizeMcpClient(world.env)).accessToken;
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: async (input, init) => fetchApp(new Request(input, init), world.env),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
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
async function putUpload(upload: Upload, body: RequestInit["body"], url = upload.uploadUrl, headers: Record<string, string> = {}, remoteAddress?: string): Promise<Response> {
  // Node needs duplex for a streamed body.
  const init = { method: "PUT", headers: { ...upload.headers, ...headers }, body, duplex: "half" } as RequestInit;
  return fetchApp(new Request(url, init), world.env, remoteAddress);
}

/** Changes a Channel in the dashboard. */
async function patchChannel(id: string, body: unknown): Promise<unknown> {
  return world.call("PATCH", `/api/channels/${id}`, body);
}

describe("connecting a client", () => {
  it.each(["http://localhost:8787", "http://host.docker.internal:8787"])("tells a client without a token at %s where to sign in, on that origin", async (origin) => {
    const response = await postMcp(world.env, null, LIST_TOOLS, origin);
    const resource = (await (await send(`${origin}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[] };
    const server = (await (await send(`${origin}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    expect(server).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("sends the browser to the dashboard's approval page with what it must show, in a cookie plain http keeps", async () => {
    const { authorizeResponse } = await startMcpAuthorization(world.env, { name: "Cursor <b>" });
    const page = new URL(authorizeResponse.headers.get("location")!, ORIGIN);
    const shown = JSON.parse(Buffer.from(page.searchParams.get("client")!, "base64url").toString());

    expect(authorizeResponse.status).toBe(302);
    expect(page.pathname).toBe("/connect-client");
    expect(shown).toEqual({ clientName: "Cursor <b>", clientDomain: null, redirectHost: "127.0.0.1", isLoopback: true });
    expect(authorizeResponse.headers.getSetCookie()).toEqual([expect.stringMatching(/^yt_mcp_oauth-/)]);
    expect(authorizeResponse.headers.getSetCookie()[0]).not.toMatch(/Secure/i);
  });

  it("registers, is approved, gets a token and lists and calls the tools with it", async () => {
    const { accessToken, redirectTo } = await authorizeMcpClient(world.env);
    const back = new URL(redirectTo);
    const client = await connectMcp(accessToken);

    const tools = (await client.listTools()).tools.map((t) => t.name);
    const listed = await listMcpChannels(client);

    expect(`${back.origin}${back.pathname}`).toBe(MCP_REDIRECT_URI);
    expect(back.searchParams.get("state")).toBe("st4te");
    // The code travels in a URL: it mustn't carry the owner's email.
    expect(redirectTo).not.toContain("example.com");
    expect(tools.sort()).toEqual(["create_media_upload", "list_channels", "list_posted_media", "post_media"]);
    expect(listed.map((c) => c.id).sort()).toEqual(channels.map((c) => c.id).sort());
  });

  it("serves a client at host.docker.internal under that origin, with the owner approving on localhost", async () => {
    const docker = "http://host.docker.internal:8787";

    const { accessToken, redirectTo } = await authorizeMcpClient(world.env, { origin: docker });
    const upload = await callMcpTool<Upload>(world.env, accessToken, "create_media_upload", { filename: "a.png", contentType: "image/png", sizeBytes: 4 }, docker);
    const onLocalhost = await postMcp(world.env, accessToken, LIST_TOOLS);

    expect(new URL(redirectTo).searchParams.get("iss")).toBe(docker);
    expect(upload).toMatchObject({ isError: false, value: { uploadUrl: expect.stringMatching(/^http:\/\/host\.docker\.internal:8787\/media\/uploads\//) } });
    // One machine, one resource: the token is localhost's too.
    expect(onLocalhost.status).toBe(200);
  });

  it("sends the client back with access_denied when the owner refuses, and records it", async () => {
    const authorization = await startMcpAuthorization(world.env, { name: "Sketchy" });

    const consent = await decideConsent(world.env, authorization, "deny");
    const { redirectTo } = (await consent.json()) as { redirectTo: string };
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");

    expect(consent.status).toBe(200);
    expect(new URL(redirectTo).searchParams.get("error")).toBe("access_denied");
    expect(new URL(redirectTo).searchParams.get("code")).toBeNull();
    expect(body.items[0]).toMatchObject({ action: "mcp_client_deny", via: "dashboard", email: OWNER_EMAIL, target: { kind: "mcp_client", label: "Sketchy" } });
  });

  it("needs a signed-in allowed email to approve", async () => {
    const authorization = await startMcpAuthorization(world.env, { sessionCookie: "yt_mcp_session=nope" });

    const consent = await decideConsent(world.env, authorization, "approve");

    expect(consent.status).toBe(401);
  });

  it("won't approve without the browser that opened /authorize", async () => {
    const authorization = await startMcpAuthorization(world.env);

    // Signed in, but without the consent cookie /authorize set.
    const consent = await decideConsent(world.env, { ...authorization, cookie: authorization.cookie.split("; ")[0]! }, "approve");

    expect(consent.status).toBe(400);
  });
});

describe("approved clients", () => {
  it("are listed in Settings, and refused once revoked", async () => {
    const { accessToken } = await authorizeMcpClient(world.env, { name: "Claude" });
    await callTool(await connectMcp(accessToken), "list_channels");

    const listed = (await world.call<McpClient[]>("GET", "/api/mcp-clients")).body;
    const revoke = await world.call("DELETE", `/api/mcp-clients/${listed[0]!.id}`);
    const after = await postMcp(world.env, accessToken, LIST_TOOLS);

    expect(listed).toEqual([expect.objectContaining({ name: "Claude", approvedByEmail: OWNER_EMAIL, createdAt: expect.any(Number) })]);
    expect(revoke.status).toBe(204);
    expect(after.status).toBe(401);
    expect((await world.call<McpClient[]>("GET", "/api/mcp-clients")).body).toEqual([]);
    expect((await world.call<Page<ActivityEntry>>("GET", "/api/activity")).body.items[0]).toMatchObject({ action: "mcp_client_revoke", target: { kind: "mcp_client", label: "Claude" } });
  });

  it("are refused, with a way to sign in again, once their email leaves the allowlist", async () => {
    const { accessToken } = await authorizeMcpClient(world.env);
    await writeAllowedEmails(world.env.DB, ["someone-else@example.com"]).run();

    const response = await postMcp(world.env, accessToken, LIST_TOOLS);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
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

  it("keeps no Media and no file from a PUT cut short", async () => {
    const client = await connectMcp();
    const cutShort = () => new ReadableStream({ start: (controller) => (controller.enqueue(new Uint8Array(1024)), controller.close()) });
    const broken = () => new ReadableStream({ start: (controller) => (controller.enqueue(new Uint8Array(1024)), controller.error(new Error("connection reset"))) });

    for (const body of [cutShort(), broken()]) {
      const upload = await createUpload(client, 4096);
      await putUpload(upload, body).catch(() => null);

      expect(await world.env.DB.prepare("SELECT id FROM media WHERE id = ?").bind(upload.mediaId).first()).toBeNull();
    }
    expect(listMediaFiles(world.env).filter((name) => !name.endsWith(".part"))).toEqual([]);
  });

  it("refuses a file larger than the free disk space before writing any of it", async () => {
    const client = await connectMcp();
    world.env.MEDIA.readFreeBytes = async () => 3 * 1024 ** 3;
    const upload = await createUpload(client, 4 * 1024 ** 3);
    let bytesRead = 0;
    const body = new ReadableStream({ pull: (controller) => ((bytesRead += 1024), controller.enqueue(new Uint8Array(1024))) });

    const response = await putUpload(upload, body);

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe("There isn't enough free disk space for this file: it needs 4.0 GB and 3.0 GB is free.");
    expect(listMediaFiles(world.env)).toEqual([]);
  });
});

describe("an idle client", () => {
  it("is gone from Settings once its approval expires, 30 days after last use", async () => {
    await authorizeMcpClient(world.env, { name: "Claude" });
    const listClients = async () => (await world.call<McpClient[]>("GET", "/api/mcp-clients")).body;
    expect(await listClients()).toHaveLength(1);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 30 * 86_400_000 + 60_000);

    expect(await listClients()).toEqual([]);
  });

  it("has its expired records removed by housekeeping", async () => {
    await authorizeMcpClient(world.env, { name: "Claude" });
    const countRecords = () => world.env.DB.rows<{ count: number }>("SELECT count(*) AS count FROM oauth_kv")[0]!.count;
    const before = countRecords();
    await runUpkeep(world.env);
    const kept = countRecords();

    vi.useFakeTimers({ toFake: ["Date"] });
    // Past every record's expiry: the client registration's is the longest.
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    await runUpkeep(world.env);

    expect(before).toBeGreaterThan(0);
    expect(kept).toBe(before);
    expect(countRecords()).toBe(0);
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
    expect(world.countUploads()).toBe(0);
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

  it("posts at once when a mandatory release time is left out, null or empty, and schedules one that's given", async () => {
    await patchChannel(channel.id, { fieldSettings: { mandatory: ["title", "publishAt"], defaults: {} } });
    const releaseAt = new Date(Date.now() + 86_400_000).toISOString();
    const fieldsOf = async (answer: { value: unknown }) => (await world.readPost((answer.value as { postId: PostId }).postId)).post.fields;

    const answers = [await postMedia(channel.id, { title: "Rye" }), await postMedia(channel.id, { title: "Rye", publishAt: null }), await postMedia(channel.id, { title: "Rye", publishAt: "" })];
    const scheduled = await postMedia(channel.id, { title: "Rye", publishAt: releaseAt });

    for (const answer of answers) expect(await fieldsOf(answer)).not.toHaveProperty("publishAt");
    expect(await fieldsOf(scheduled)).toMatchObject({ publishAt: releaseAt });
  });

  it("tells the AI a mandatory release time may be null", async () => {
    await patchChannel(channel.id, { fieldSettings: { mandatory: ["title", "publishAt"], defaults: {} } });

    const listed = await listMcpChannels(await connectMcp());

    expect(listed.find((c) => c.id === channel.id)!.fields.publishAt).toMatchObject({ type: ["string", "null"], description: expect.stringContaining("Empty posts it now") });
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
    await world.env.UPLOADS.run();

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
    world.network.on(YOUTUBE_INSERT, async () =>
      Response.json({ error: { code: 400, message: "The video title is invalid.", errors: [{ reason: "invalidTitle" }] } }, { status: 400 }),
    );
    const { post } = await world.postVideo(channel);
    await world.env.UPLOADS.run();

    const [failed] = (await listPosted()).items;
    const detail = await world.call<{ post: { error: { message: string } } }>("GET", `/api/posts/${post.id}`);
    world.network.on(YOUTUBE_INSERT, world.youtube.routes[YOUTUBE_INSERT]!);
    const retry = await world.call<{ post: { status: string } }>("POST", `/api/posts/${post.id}/retry`);
    await world.env.UPLOADS.run();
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

  it("names the client it was approved under and the approving email for a tool call", async () => {
    const { accessToken, clientId } = await authorizeMcpClient(world.env, { name: "Claude Desktop" });
    const client = await connectMcp(accessToken);

    const answer = await callTool<McpResults["post_media"]>(client, "post_media", { mediaId: (await world.uploadVideo()).id, channelId: channel.id, fields: { title: "Rye day" } });

    expect(answer.isError).toBe(false);
    expect(await readMcpActivity()).toEqual([expect.objectContaining({ action: "post_create", via: "mcp", email: OWNER_EMAIL, clientId, clientName: "Claude Desktop", outcome: "ok" })]);
  });

  it("attributes an upload through the upload URL to the client and email that asked for it", async () => {
    const { accessToken, clientId } = await authorizeMcpClient(world.env);
    const client = await connectMcp(accessToken);

    const upload = await createUpload(client, 2048, "image/png", "loaf.png");
    const response = await putUpload(upload, new Uint8Array(2048).fill(1), upload.uploadUrl, {}, "198.51.100.4");

    expect(response.status).toBe(200);
    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({
        action: "media_upload",
        via: "mcp",
        email: OWNER_EMAIL,
        clientId,
        clientName: CLIENT_NAME,
        target: { kind: "media", id: upload.mediaId, label: null },
        detail: { type: "image/png", sizeBytes: 2048 },
        ip: "198.51.100.4",
        outcome: "ok",
      }),
    ]);
  });

  it.each(["clientName", "email"])("refuses an upload URL whose %s was changed", async (param) => {
    const client = await connectMcp();
    const upload = await createUpload(client, 4, "image/png", "a.png");
    const changed = new URL(upload.uploadUrl);
    changed.searchParams.set(param, "someone-else@example.com");
    const url = changed.href;

    const response = await putUpload(upload, new Uint8Array(4), url);

    expect(url).not.toBe(upload.uploadUrl);
    expect(response.status).toBe(400);
  });
});
