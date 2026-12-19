// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// No sign-in, chosen at setup or in Settings, through the Worker (seam 1): the dashboard and /mcp answer
// without a session or token, no OAuth is offered, and Activity has no email.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ApiError, Bootstrap, ChannelSummary, Page, SetupState, Settings } from "../../shared/api";
import worker from "../index";
import { createCookieCaller, ORIGIN, type ApiCaller } from "../testing/api-client";
import { createFakeContext, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";
import { authorizeMcpClient, callMcpTool, postMcp } from "../testing/mcp-client";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { completeSetup, GOOGLE_CLIENT } from "../testing/sign-in";
import type { McpResults } from "../mcp/tools";

const LIST_TOOLS = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const DOCKER_ORIGIN = "http://host.docker.internal:8787";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function send(env: FakeEnv, url: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(url, { redirect: "manual", ...init }), env, createFakeContext());
}

/** A dashboard caller with no cookie at all. */
function createAnonymousCaller(env: FakeEnv): ApiCaller {
  return createCookieCaller(env, async () => "");
}

describe("setup with no sign-in", () => {
  let env: FakeEnv;
  let call: ApiCaller;
  let logs: string[];

  beforeEach(() => {
    vi.stubGlobal("fetch", createFakeNetwork().fetch);
    env = createFakeEnv();
    call = createAnonymousCaller(env);
    logs = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
  });

  async function readCode(): Promise<string> {
    await call("GET", "/api/setup");
    return /setup code: (\w+)/.exec(logs.join(" "))![1]!;
  }

  it("asks for no emails, still needs the code and the Google client, and closes setup", async () => {
    const code = await readCode();

    const wrongCode = await call<ApiError>("PUT", "/api/setup", { code: "WRONGWRONG", access: "open", google: GOOGLE_CLIENT });
    const noGoogle = await call<ApiError>("PUT", "/api/setup", { code, access: "open" });
    const saved = await call("PUT", "/api/setup", { code, access: "open", google: GOOGLE_CLIENT });
    const setup = (await call<SetupState>("GET", "/api/setup")).body;
    const again = await call("PUT", "/api/setup", { code, access: "open", google: GOOGLE_CLIENT });

    expect(wrongCode.status).toBe(403);
    expect(noGoogle.body).toMatchObject({ error: { code: "validation", field: "google.clientId" } });
    expect(saved.status).toBe(204);
    expect(setup).toMatchObject({ accessMode: "open", setup: { isOpen: false }, signInProviders: ["google"] });
    expect(again.status).toBe(409);
  });

  it("still asks for emails with sign-in, and refuses an unknown choice", async () => {
    const code = await readCode();

    const noEmails = await call<ApiError>("PUT", "/api/setup", { code, access: "sign_in", google: GOOGLE_CLIENT });
    const unknown = await call<ApiError>("PUT", "/api/setup", { code, access: "anyone", google: GOOGLE_CLIENT });
    const setup = (await call<SetupState>("GET", "/api/setup")).body;

    expect(noEmails.body).toMatchObject({ error: { code: "validation", field: "allowedEmails" } });
    expect(unknown.body).toMatchObject({ error: { code: "validation", field: "access" } });
    expect(setup).toMatchObject({ accessMode: null, setup: { isOpen: true } });
  });
});

describe("with no sign-in", () => {
  let world: PostingHarness;
  let anyone: ApiCaller;
  let channel: ChannelSummary;

  beforeEach(async () => {
    world = await createPostingHarness();
    await completeSetup(world.env, { access: "open" });
    channel = (await world.connectYouTube())[0]!;
    anyone = createAnonymousCaller(world.env);
  });

  it.each(["/api/bootstrap", "/api/channels", "/api/posts", "/api/activity", "/api/settings", "/api/notifications", "/api/mcp-clients"])(
    "answers GET %s without a session",
    async (path) => {
      expect((await anyone("GET", path)).status).toBe(200);
    },
  );

  it("loads the dashboard with no user, and sends sign-in back home", async () => {
    const bootstrap = (await anyone<Bootstrap>("GET", "/api/bootstrap")).body;
    const start = await send(world.env, `${ORIGIN}/auth/google/start`);

    expect(bootstrap.user).toBeNull();
    expect(bootstrap.settings.accessMode).toBe("open");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toBe("/");
  });

  it.each([ORIGIN, DOCKER_ORIGIN])("serves /mcp at %s without a token or an OAuth challenge", async (origin) => {
    const response = await postMcp(world.env, null, LIST_TOOLS, origin);

    expect(response.status).toBe(200);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.text()).toContain("post_media");
  });

  it.each(["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp", "/authorize?client_id=x", "/oauth/register"])(
    "offers no OAuth: %s is 404",
    async (path) => {
      expect((await send(world.env, `${ORIGIN}${path}`, path === "/oauth/register" ? { method: "POST", body: "{}" } : {})).status).toBe(404);
    },
  );

  it("still serves create_media_upload's URL", async () => {
    const upload = await callMcpTool<McpResults["create_media_upload"]>(world.env, null, "create_media_upload", { filename: "rye.mp4", contentType: "video/mp4", sizeBytes: 16 });
    if (upload.isError) throw new Error(upload.value);

    const response = await send(world.env, upload.value.uploadUrl, { method: "PUT", headers: upload.value.headers, body: new Uint8Array(16) });

    expect(response.status).toBe(200);
  });

  it("records the dashboard and the MCP client, named by its User-Agent, with no email", async () => {
    await anyone("PATCH", "/api/settings", { timezone: "Europe/Lisbon" });
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_media", arguments: { mediaId: (await world.uploadVideo()).id, channelId: channel.id, fields: { title: "Rye day" } } } };
    const answer = await send(world.env, `${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "claude-code/2.0.1 (external, cli)" },
      body: JSON.stringify(call),
    });

    // The answer streams: the entry is written by the time it has been read.
    await answer.text();
    const { items } = (await anyone<Page<ActivityEntry>>("GET", "/api/activity")).body;

    expect(items.find((e) => e.action === "post_create")).toMatchObject({ via: "mcp", email: null, clientName: "claude-code/2.0.1" });
    expect(items.find((e) => e.action === "settings_update")).toMatchObject({ via: "dashboard", email: null });
  });

  it("is still behind the Host allowlist", async () => {
    expect((await postMcp(world.env, null, LIST_TOOLS, "http://example.com")).status).toBe(403);
  });
});

describe("switching in Settings", () => {
  it("turns sign-in on only with an allowed email, then needs a session, and keeps approved clients", async () => {
    const world = await createPostingHarness();
    await world.connectYouTube();
    // Approved with sign-in on: the owner's session is in the harness's caller.
    const { accessToken } = await authorizeMcpClient(world.env);
    await world.call("PATCH", "/api/settings", { access: "open" });
    const anyone = createAnonymousCaller(world.env);
    const openBootstrap = await anyone("GET", "/api/bootstrap");
    await world.env.DB.prepare("UPDATE settings SET value = '[]' WHERE key = 'allowed_emails'").run();

    const noEmails = await anyone<ApiError>("PATCH", "/api/settings", { access: "sign_in" });
    const switched = await anyone<Settings>("PATCH", "/api/settings", { access: "sign_in", allowedEmails: ["owner@example.com"] });
    const afterBootstrap = await anyone("GET", "/api/bootstrap");
    const tools = await postMcp(world.env, accessToken, LIST_TOOLS);
    const { items } = (await world.call<Page<ActivityEntry>>("GET", "/api/activity")).body;

    expect(openBootstrap.status).toBe(200);
    expect(noEmails.body).toMatchObject({ error: { code: "validation", field: "allowedEmails" } });
    expect(switched.body).toMatchObject({ accessMode: "sign_in", allowedEmails: ["owner@example.com"] });
    expect(afterBootstrap.status).toBe(401);
    expect(tools.status).toBe(200);
    expect(items.filter((e) => e.action === "settings_update").map((e) => [e.email, e.detail])).toEqual([
      [null, { settings: ["accessMode", "allowedEmails"] }],
      ["owner@example.com", { settings: ["accessMode"] }],
    ]);
  });
});
