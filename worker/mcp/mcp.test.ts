// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The remote MCP server through the Worker (seam 1): an MCP client registers, the owner approves it
// in the dashboard, and the client schedules posts with the tools until it is revoked.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ActivityEntry, McpClient, Page, PostDetail } from "../../shared/api";
import { createPkceChallenge, createRandomToken } from "../crypto";
import worker from "../index";
import { answerBluesky } from "../testing/fake-bluesky";
import { createFakeContext } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN, signIn } from "../testing/sign-in";

const REDIRECT_URI = "http://127.0.0.1:33418/callback";

let world: PostingHarness;
let account: AccountSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  account = await world.connectBluesky("rye.bsky.social");
});
afterEach(() => vi.unstubAllGlobals());

/** A request to the Worker as a browser or client would send it. */
function send(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), world.env, createFakeContext());
}

function readCookies(response: Response): string {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

/** Registers a client, has the owner approve it in the dashboard, and returns its tokens. */
async function authorizeClient(name = "Claude"): Promise<{ accessToken: string; refreshToken: string; clientId: string }> {
  const registration = await send("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
  });
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const verifier = createRandomToken();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: await createPkceChallenge(verifier),
    code_challenge_method: "S256",
    state: "st4te",
    resource: `${ORIGIN}/mcp`,
  });
  const authorize = await send(`/authorize?${query}`);
  const page = new URL(authorize.headers.get("location")!, ORIGIN);
  const { cookie } = await signIn(world.env, world.network, { provider: "github", email: "owner@example.com" });
  const consent = await send("/api/mcp-consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie: `${cookie}; ${readCookies(authorize)}` },
    body: JSON.stringify({ handle: page.searchParams.get("handle"), decision: "approve" }),
  });
  const { redirectTo } = (await consent.json()) as { redirectTo: string };
  const back = new URL(redirectTo);
  const token = await send("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource: `${ORIGIN}/mcp` }),
  });
  const tokens = (await token.json()) as { access_token: string; refresh_token: string };
  expect(back.searchParams.get("state")).toBe("st4te");
  // The code travels in a URL: it mustn't carry the owner's email.
  expect(redirectTo).not.toContain("example.com");
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, clientId };
}

/** An MCP client using the token, talking to the Worker in-process. */
async function connectMcp(accessToken: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (input, init) => worker.fetch(new Request(input, init), world.env, createFakeContext()),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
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

describe("authorising a client", () => {
  it("tells an unauthorised client where to sign in", async () => {
    const response = await send("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const metadata = (await (await send("/.well-known/oauth-protected-resource/mcp")).json()) as { authorization_servers: string[] };
    const server = (await (await send("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(metadata.authorization_servers).toEqual([ORIGIN]);
    expect(server).toMatchObject({ authorization_endpoint: `${ORIGIN}/authorize`, registration_endpoint: `${ORIGIN}/oauth/register`, code_challenge_methods_supported: ["S256"] });
  });

  it("sends the browser to the dashboard's approval page with what the page must show", async () => {
    const registration = await send("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Cursor <b>", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }),
    });
    const { client_id } = (await registration.json()) as { client_id: string };
    const query = new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT_URI, code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s" });

    const response = await send(`/authorize?${query}`);
    const page = new URL(response.headers.get("location")!, ORIGIN);
    const shown = JSON.parse(Buffer.from(page.searchParams.get("client")!, "base64url").toString());

    expect(response.status).toBe(302);
    expect(page.pathname).toBe("/connect-client");
    expect(shown).toEqual({ clientName: "Cursor <b>", clientDomain: null, redirectHost: "127.0.0.1", isLoopback: true });
    expect(response.headers.getSetCookie().join()).toContain("__Host-");
  });

  it("won't approve without the browser that opened the page", async () => {
    const { cookie } = await signIn(world.env, world.network, { provider: "github", email: "owner@example.com" });
    const registration = await send("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "X", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }) });
    const { client_id } = (await registration.json()) as { client_id: string };
    const authorize = await send(`/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT_URI, code_challenge: "x".repeat(43), code_challenge_method: "S256" })}`);
    const handle = new URL(authorize.headers.get("location")!, ORIGIN).searchParams.get("handle");

    // Signed in, but without the consent cookie /authorize set.
    const consent = await send("/api/mcp-consent", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie }, body: JSON.stringify({ handle, decision: "approve" }) });

    expect(consent.status).toBe(400);
  });

  it("needs a signed-in owner to approve", async () => {
    const consent = await send("/api/mcp-consent", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ handle: "h", decision: "approve" }) });

    expect(consent.status).toBe(401);
  });
});

describe("the tools", () => {
  it("lets an approved client schedule a post the dashboard then shows", async () => {
    const { accessToken } = await authorizeClient();
    const client = await connectMcp(accessToken);

    const tools = (await client.listTools()).tools.map((t) => t.name);
    const accounts = await callTool<AccountSummary[]>(client, "list_accounts");
    // Tomorrow at 09:00 in UTC+01:00, written as an agent would.
    const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) + "T09:00:00+01:00";
    const created = await callTool<PostDetail>(client, "create_post", { text: "Rye from an agent", accountIds: [account.id], schedule: { kind: "at", at } });
    const post = created.value as PostDetail;
    const seen = await world.readPost(post.post.id);

    expect(tools).toContain("create_post");
    expect((accounts.value as AccountSummary[]).map((a) => a.id)).toEqual([account.id]);
    expect(seen.post).toMatchObject({ status: "scheduled", scheduledAt: Date.parse(at) });
    expect(seen.events.map((e) => e.message)).toContain("Created from an MCP client");
  });

  it("publishes once for a repeated idempotency key", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);
    const input = { text: "Once only", accountIds: [account.id], schedule: { kind: "now" }, idempotencyKey: "agent-42" };

    const first = await callTool<PostDetail>(client, "create_post", input);
    const second = await callTool<PostDetail>(client, "create_post", input);
    await world.env.DELIVERY.runAlarms();

    expect((second.value as PostDetail).post.id).toBe((first.value as PostDetail).post.id);
    expect(world.countBlueskyCreates()).toBe(1);
  });

  it("explains refusals the agent can fix, and frees the key for the fixed call", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);

    const refused = await callTool(client, "create_post", { text: "x".repeat(400), accountIds: [account.id], schedule: { kind: "now" }, idempotencyKey: "k" });
    const fixed = await callTool<PostDetail>(client, "create_post", { text: "Short", accountIds: [account.id], schedule: { kind: "now" }, idempotencyKey: "k" });

    expect(refused).toMatchObject({ isError: true, value: expect.stringContaining("300") });
    expect(fixed.isError).toBe(false);
  });

  it("sends the agent to the dashboard when an account must be reconnected", async () => {
    await world.env.DB.prepare("UPDATE accounts SET status = 'needs_reconnect'").run();
    const client = await connectMcp((await authorizeClient()).accessToken);

    const result = await callTool(client, "create_post", { text: "Hi", accountIds: [account.id], schedule: { kind: "now" } });

    expect(result.value).toMatchObject({ needsBrowser: true, url: `${ORIGIN}/accounts` });
  });

  it("tells the agent when media storage is full, both when asking for an upload URL and when using one", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);
    const bytes = new Uint8Array(2048).fill(1);
    const issued = (await callTool<{ uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: bytes.length })).value as {
      uploadUrl: string;
      headers: Record<string, string>;
    };
    world.env.MEDIA_STORAGE_LIMIT_GB = "0.000001";

    const refused = await callTool(client, "create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: bytes.length });
    const put = await worker.fetch(new Request(issued.uploadUrl, { method: "PUT", headers: issued.headers, body: bytes }), world.env, createFakeContext());

    expect(refused.isError).toBe(true);
    expect(refused.value).toContain("storage is full");
    expect(put.status).toBe(400);
  });

  it("uploads media through a single-use URL and posts it", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);
    const bytes = new Uint8Array(2048).fill(1);

    const upload = (await callTool<{ mediaId: string; uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: bytes.length })).value as {
      mediaId: string;
      uploadUrl: string;
      headers: Record<string, string>;
    };
    const put = () => worker.fetch(new Request(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: bytes }), world.env, createFakeContext());
    const first = await put();
    const again = await put();
    const forged = await worker.fetch(new Request(upload.uploadUrl.replace("size=2048", "size=99"), { method: "PUT", headers: upload.headers, body: bytes }), world.env, createFakeContext());
    const created = await callTool<PostDetail>(client, "create_post", { text: "Fresh loaf", accountIds: [account.id], mediaIds: [upload.mediaId], schedule: { kind: "draft" } });

    expect(first.status).toBe(200);
    expect(again.status).toBe(409);
    expect(forged.status).toBe(400);
    expect((created.value as PostDetail).media.map((m) => m.id)).toEqual([upload.mediaId]);
  });
});

describe("approved clients", () => {
  it("are listed in Settings, and refused once revoked", async () => {
    const { accessToken } = await authorizeClient("Claude");
    const client = await connectMcp(accessToken);
    await callTool(client, "list_accounts");

    const listed = (await world.call<McpClient[]>("GET", "/api/mcp-clients")).body;
    const revoke = await world.call("DELETE", `/api/mcp-clients/${listed[0]!.id}`);
    const after = await send("/mcp", { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

    expect(listed).toEqual([expect.objectContaining({ name: "Claude", authorizedByEmail: "owner@example.com", lastUsedAt: expect.any(Number) })]);
    expect(revoke.status).toBe(204);
    expect(after.status).toBe(401);
    expect((await world.call<McpClient[]>("GET", "/api/mcp-clients")).body).toEqual([]);
  });

  it("are refused when their owner's email leaves the allowlist", async () => {
    const { accessToken } = await authorizeClient();
    world.env.ALLOWED_EMAILS = "someone-else@example.com";

    const response = await send("/mcp", { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

    expect(response.status).toBe(403);
  });
});

describe("Activity", () => {
  /** The owner's entries that came through MCP, oldest first. */
  async function readMcpActivity(): Promise<ActivityEntry[]> {
    const { body } = await world.call<Page<ActivityEntry>>("GET", "/api/activity");
    return body.items.filter((e) => e.via === "mcp").reverse();
  }

  it("records a state-changing tool call under the owner's email with the client's name", async () => {
    const { accessToken, clientId } = await authorizeClient("Claude");
    const client = await connectMcp(accessToken);

    const created = await callTool<PostDetail>(client, "create_post", { text: "Rye", accountIds: [account.id], schedule: { kind: "draft" } });
    const entries = await readMcpActivity();

    expect(entries).toEqual([
      expect.objectContaining({
        action: "post_create",
        via: "mcp",
        clientId,
        clientName: "Claude",
        target: { kind: "post", id: (created.value as PostDetail).post.id, label: null },
        detail: { mode: "draft", accountIds: [account.id] },
        outcome: "ok",
      }),
    ]);
  });

  it("records a replayed create_post with the same idempotency key once", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);
    const input = { text: "Rye", accountIds: [account.id], schedule: { kind: "draft" }, idempotencyKey: "rye-1" };

    const first = await callTool<PostDetail>(client, "create_post", input);
    const replay = await callTool<PostDetail>(client, "create_post", input);

    expect((replay.value as PostDetail).post.id).toBe((first.value as PostDetail).post.id);
    expect((await readMcpActivity()).map((e) => e.action)).toEqual(["post_create"]);
  });

  it("records a retry with the retried Delivery ids, as the dashboard does", async () => {
    answerBluesky(world.network, { onCreate: () => Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 }) });
    const { body: failed } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye", accountIds: [account.id], schedule: { kind: "now" } });
    await world.env.DELIVERY.runAlarms({ until: Date.now() + 60_000 });
    answerBluesky(world.network);
    const client = await connectMcp((await authorizeClient()).accessToken);

    await callTool(client, "retry_delivery", { postId: failed.post.id });

    expect(await readMcpActivity()).toEqual([expect.objectContaining({ action: "post_retry", detail: { deliveryIds: failed.deliveries.map((d) => d.id) } })]);
  });

  it("records nothing for read-only tools", async () => {
    const client = await connectMcp((await authorizeClient()).accessToken);

    await callTool(client, "list_providers");
    await callTool(client, "list_accounts");
    await callTool(client, "get_limits");
    await callTool(client, "list_posts");

    expect(await readMcpActivity()).toEqual([]);
  });

  it("records a refused change as failed, with the reason the agent was given", async () => {
    const client = await connectMcp((await authorizeClient("Cursor")).accessToken);

    const refused = await callTool(client, "create_post", { text: "x".repeat(400), accountIds: [account.id], schedule: { kind: "now" } });
    const missing = await callTool(client, "delete_post", { postId: "post_gone" });

    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({ action: "post_create", clientName: "Cursor", target: { kind: "post", id: null, label: null }, detail: { mode: "now", accountIds: [account.id] }, outcome: "failed", failure: refused.value }),
      expect.objectContaining({ action: "post_delete", target: { kind: "post", id: "post_gone", label: null }, outcome: "failed", failure: missing.value }),
    ]);
    expect(refused.value).toContain("300");
  });

  it("records a change that needs the dashboard as failed, with what the agent was told", async () => {
    await world.env.DB.prepare("UPDATE accounts SET status = 'needs_reconnect'").run();
    const client = await connectMcp((await authorizeClient()).accessToken);

    const result = await callTool<{ message: string }>(client, "create_post", { text: "Hi", accountIds: [account.id], schedule: { kind: "now" } });

    expect(await readMcpActivity()).toEqual([expect.objectContaining({ action: "post_create", outcome: "failed", failure: (result.value as { message: string }).message })]);
  });

  /** One call of each state-changing tool, and the action it must record. */
  const STATE_CHANGING_CALLS: Record<string, { action: ActivityEntry["action"]; call(client: Client): Promise<string> }> = {
    create_post: {
      action: "post_create",
      call: async (client) => ((await callTool<PostDetail>(client, "create_post", { text: "Rye", accountIds: [account.id], schedule: { kind: "draft" } })).value as PostDetail).post.id,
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
    return (await world.call<PostDetail>("POST", "/api/posts", { text: "Rye", accountIds: [account.id], schedule: { kind: "draft" } })).body.post.id;
  }

  async function uploadMedia(client: Client): Promise<{ mediaId: string; response: Response }> {
    const bytes = new Uint8Array(2048).fill(1);
    const upload = (await callTool<{ mediaId: string; uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: bytes.length }))
      .value as { mediaId: string; uploadUrl: string; headers: Record<string, string> };
    const response = await worker.fetch(new Request(upload.uploadUrl, { method: "PUT", headers: { ...upload.headers, "cf-connecting-ip": "198.51.100.4" }, body: bytes }), world.env, createFakeContext());
    return { mediaId: upload.mediaId, response };
  }

  it("records exactly one entry for every tool that isn't read-only", async () => {
    const { accessToken, clientId } = await authorizeClient("Claude");
    const client = await connectMcp(accessToken);
    const stateChanging = (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);

    expect(Object.keys(STATE_CHANGING_CALLS).sort()).toEqual(stateChanging.sort());
    for (const name of stateChanging) {
      const before = (await readMcpActivity()).length;
      const targetId = await STATE_CHANGING_CALLS[name]!.call(client);
      const added = (await readMcpActivity()).slice(before);

      expect(added, name).toEqual([expect.objectContaining({ action: STATE_CHANGING_CALLS[name]!.action, target: expect.objectContaining({ id: targetId }), via: "mcp", clientId, clientName: "Claude" })]);
    }
  });

  it("attributes an upload through the upload URL to the client that asked for it", async () => {
    const { accessToken, clientId } = await authorizeClient("Claude");
    const client = await connectMcp(accessToken);

    const { mediaId, response } = await uploadMedia(client);

    expect(response.status).toBe(200);
    expect(await readMcpActivity()).toEqual([
      expect.objectContaining({ action: "media_upload", via: "mcp", clientId, clientName: "Claude", target: { kind: "media", id: mediaId, label: null }, detail: { type: "image/png", sizeBytes: 2048 }, ip: "198.51.100.4", outcome: "ok" }),
    ]);
  });

  it("refuses an upload URL whose client was changed", async () => {
    const { accessToken, clientId } = await authorizeClient("Claude");
    const client = await connectMcp(accessToken);
    const upload = (await callTool<{ uploadUrl: string; headers: Record<string, string> }>(client, "create_media_upload", { filename: "a.png", contentType: "image/png", sizeBytes: 4 })).value as {
      uploadUrl: string;
      headers: Record<string, string>;
    };
    const url = upload.uploadUrl.replace(encodeURIComponent(clientId), "someone-else");

    const response = await worker.fetch(new Request(url, { method: "PUT", headers: upload.headers, body: new Uint8Array(4) }), world.env, createFakeContext());

    expect(url).not.toBe(upload.uploadUrl);
    expect(response.status).toBe(400);
  });
});
