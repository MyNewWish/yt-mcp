// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Connectors and Channels through the Worker (spec, seam 1), with YouTube as the Connector.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ApiError, ChannelSummary, ConnectorDetail, ConnectorSummary, PostDetail } from "../../shared/api";
import type { Connection } from "../../shared/domain";
import worker from "../index";
import { createFakeContext, createFakeEnv, TEST_MCP_KEY, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { createOwnerCookie, ORIGIN } from "../testing/api-client";
import { createFakeYouTube, YOUTUBE_TOKEN, type FakeYouTube } from "../testing/fake-youtube";

const CLIENT_SECRET = "GOCSPX-secret";

let network: FakeNetwork;
let env: FakeEnv;
let youtube: FakeYouTube;
let cookie: string;

beforeEach(async () => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  env = createFakeEnv();
  youtube = createFakeYouTube();
  for (const [route, handler] of Object.entries(youtube.routes)) network.on(route, handler);
  cookie = await createOwnerCookie(env);
});
afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { origin: ORIGIN, cookie };
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, createFakeContext());
}

async function saveApp(values: Record<string, string> = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: CLIENT_SECRET }): Promise<Response> {
  return call("PUT", "/api/connectors/youtube/app", { values });
}

/** Signs in to Google once; returns where the callback sent the browser. */
async function connectYouTube(): Promise<Response> {
  const { redirectUrl } = (await (await call("POST", "/api/connectors/youtube/connect", {})).json()) as { redirectUrl: string };
  return call("GET", `/oauth/youtube/callback?code=c&state=${new URL(redirectUrl).searchParams.get("state")}`);
}

async function listChannels(): Promise<ChannelSummary[]> {
  return (await (await call("GET", "/api/channels")).json()) as ChannelSummary[];
}

describe("Connectors", () => {
  it("lists YouTube as needing its Google Cloud app first", async () => {
    const connectors = (await (await call("GET", "/api/connectors")).json()) as ConnectorSummary[];

    expect(connectors.map((p) => p.id)).toEqual(["youtube"]);
    expect(connectors[0]).toMatchObject({ name: "YouTube", isAppConfigured: false, channelCount: 0, setupUrl: "/connectors/youtube" });
  });

  it("gives the wizard everything about a Connector", async () => {
    const detail = (await (await call("GET", "/api/connectors/youtube")).json()) as ConnectorDetail;

    expect(detail).toMatchObject({ connectKind: "oauth", callbackUrl: `${ORIGIN}/oauth/youtube/callback`, savedSecretKeys: [], appValues: {} });
    expect(detail.appFields.map((f) => f.key)).toEqual(["clientId", "clientSecret", "publishingStatus"]);
    expect(detail.guide.steps.map((s) => s.title)).toEqual(["Create a Google Cloud project", "Set up the consent screen", "Testing or In production", "Create the OAuth client"]);
    expect(detail.optionsSchema).toMatchObject({ type: "object" });
  });

  it("checks the app's fields before saving them", async () => {
    const bad = await saveApp({ clientId: "not-a-google-id", clientSecret: CLIENT_SECRET });
    const missing = await saveApp({ clientId: "123-abc.apps.googleusercontent.com" });

    expect(await bad.json()).toMatchObject({ error: { code: "validation", field: "values.clientId" } });
    expect(await missing.json()).toMatchObject({ error: { code: "validation", field: "values.clientSecret" } });
  });

  it("answers not_found for a Connector that doesn't exist", async () => {
    const response = await call("GET", "/api/connectors/myspace");

    expect(response.status).toBe(404);
  });
});

describe("Channels", () => {
  beforeEach(async () => {
    await saveApp();
  });

  it("connects every channel one Google sign-in manages, each labelled with its handle at first", async () => {
    await connectYouTube();
    const channels = await listChannels();
    const connectors = (await (await call("GET", "/api/connectors")).json()) as ConnectorSummary[];

    expect(channels.map((a) => [a.connectorId, a.label, a.platformUserId, a.status]).sort()).toEqual([
      ["youtube", "crumbshots", "UC_crumb", "active"],
      ["youtube", "ryeandco", "UC_rye", "active"],
    ]);
    expect(connectors[0]?.channelCount).toBe(2);
  });

  it("updates the login when the same channel connects again, keeping its label", async () => {
    await connectYouTube();
    const rye = (await listChannels()).find((a) => a.platformUserId === "UC_rye")!;
    await call("PATCH", `/api/channels/${rye.id}`, { label: "Personal" });

    await connectYouTube();
    const labels = (await listChannels()).map((a) => a.label).sort();

    expect(labels).toEqual(["Personal", "crumbshots"]);
  });

  it("connects nothing when Google refuses the code", async () => {
    network.on(YOUTUBE_TOKEN, () => Response.json({ error: "invalid_grant", error_description: "Bad code." }, { status: 400 }));

    await connectYouTube();

    expect(await listChannels()).toEqual([]);
  });

  it("never returns a login or the app secret from any dashboard response", async () => {
    await connectYouTube();

    const bodies = await Promise.all(["/api/channels", "/api/connections", "/api/bootstrap", "/api/connectors/youtube"].map(async (path) => (await call("GET", path)).text()));

    for (const body of bodies) {
      expect(body).not.toMatch(/ya29\.|1\/\/refresh|tokens/);
      expect(body).not.toContain(CLIENT_SECRET);
    }
  });

  it("stores logins encrypted: no token or app secret appears in the database", async () => {
    await connectYouTube();

    const dump = JSON.stringify([env.DB.rows("SELECT * FROM channels"), env.DB.rows("SELECT * FROM connections"), env.DB.rows("SELECT * FROM connector_apps")]);

    expect(dump).not.toContain("ya29.");
    expect(dump).not.toContain("1//refresh");
    expect(dump).not.toContain(CLIENT_SECRET);
    expect(dump).toContain("UC_rye");
  });

  it("renames a channel", async () => {
    await connectYouTube();
    const id = (await listChannels())[0]!.id;

    const renamed = (await (await call("PATCH", `/api/channels/${id}`, { label: "  Studio  " })).json()) as ChannelSummary;
    const blank = await call("PATCH", `/api/channels/${id}`, { label: " " });

    expect(renamed.label).toBe("Studio");
    expect(blank.status).toBe(400);
  });

  it("answers not_found for a channel or connection that doesn't exist", async () => {
    expect((await call("PATCH", "/api/channels/ch_nope", { label: "x" })).status).toBe(404);
    expect((await call("DELETE", "/api/connections/con_nope")).status).toBe(404);
  });

  it("includes Connectors and Channels in the bootstrap", async () => {
    await connectYouTube();

    const bootstrap = await (await call("GET", "/api/bootstrap")).json();

    expect(bootstrap).toMatchObject({ connectors: [expect.objectContaining({ id: "youtube", channelCount: 2 })], channels: expect.arrayContaining([expect.objectContaining({ label: "ryeandco" })]) });
  });
});

describe("Connections", () => {
  const RYE = { id: "UC_rye", snippet: { title: "Rye & Co.", customUrl: "@ryeandco", thumbnails: {} } };
  const CRUMB = { id: "UC_crumb", snippet: { title: "Crumb Shots", customUrl: "@crumbshots", thumbnails: {} } };

  beforeEach(async () => {
    await saveApp();
  });

  /** Signs in once, reaching these channels; returns the new Connection. */
  async function signIn(channels: (typeof RYE)[]): Promise<Connection> {
    youtube.channels = channels;
    await connectYouTube();
    return (await listConnections())[0]!;
  }

  async function listConnections(): Promise<Connection[]> {
    return (await (await call("GET", "/api/connections")).json()) as Connection[];
  }

  it("lists a channel two sign-ins reach once, with both sign-ins listed", async () => {
    const first = await signIn([RYE, CRUMB]);
    const second = await signIn([RYE]);
    const channels = await listChannels();
    const connections = await listConnections();
    const rye = channels.find((c) => c.platformUserId === "UC_rye")!;

    expect(channels.map((c) => c.platformUserId).sort()).toEqual(["UC_crumb", "UC_rye"]);
    expect(connections.map((c) => c.id)).toEqual([second.id, first.id]);
    expect(connections.map((c) => c.channelIds.includes(rye.id))).toEqual([true, true]);
  });

  it("uses the newest working sign-in, falls back to the older one when it's revoked, and asks for a reconnect when none is left", async () => {
    await signIn([RYE, CRUMB]);
    await signIn([RYE]);
    youtube.revokeSignIn(2);
    const rye = (await listChannels()).find((c) => c.platformUserId === "UC_rye")!;

    const viaOlder = await postTo(rye);
    youtube.revokeSignIn(1);
    const viaNone = await postTo(rye);
    const connections = await listConnections();

    expect(viaOlder).toBe("done");
    expect(network.requests.filter((r) => r.method === "POST" && r.url.pathname.startsWith("/upload/")).map((r) => r.headers.get("authorization"))).toEqual(["Bearer ya29.first-2", "Bearer ya29.first", "Bearer ya29.first"]);
    expect(viaNone).toBe("failed");
    expect(connections.map((c) => c.status)).toEqual(["needs_reconnect", "needs_reconnect"]);
    expect((await listChannels()).map((c) => c.status)).toEqual(["needs_reconnect", "needs_reconnect"]);
  });

  it("keeps a channel active while another sign-in still reaches it", async () => {
    await signIn([RYE]);
    await signIn([RYE]);
    youtube.revokeSignIn(2);
    const rye = (await listChannels())[0]!;

    await postTo(rye);

    expect((await listConnections()).map((c) => c.status)).toEqual(["needs_reconnect", "active"]);
    expect((await listChannels())[0]!.status).toBe("active");
  });

  it("falls back when renewing the newest sign-in's login is refused", async () => {
    await signIn([RYE]);
    await signIn([RYE]);
    youtube.revokeSignIn(2);
    const rye = (await listChannels())[0]!;
    // An hour on, both access tokens have expired: the post renews first.
    vi.useFakeTimers({ now: Date.now() + 2 * 3_600_000, toFake: ["Date"] });

    const status = await postTo(rye);
    vi.useRealTimers();

    expect(status).toBe("done");
    expect((await listConnections()).map((c) => c.status)).toEqual(["needs_reconnect", "active"]);
    expect(network.requests.filter((r) => r.method === "POST" && r.url.pathname.startsWith("/upload/")).map((r) => r.headers.get("authorization"))).toEqual(["Bearer ya29.renewed"]);
  });

  it("replaces a dead sign-in when the same channels sign in again", async () => {
    await signIn([RYE, CRUMB]);
    env.DB.rows("UPDATE connections SET status = 'needs_reconnect'");

    const fresh = await signIn([RYE, CRUMB]);

    expect((await listConnections()).map((c) => [c.id, c.status])).toEqual([[fresh.id, "active"]]);
  });

  it("disconnects a sign-in, deleting its login and only the channels nothing else reaches", async () => {
    const both = await signIn([RYE, CRUMB]);
    await signIn([RYE]);

    const removed = await call("DELETE", `/api/connections/${both.id}`);
    const channels = await listChannels();

    expect(removed.status).toBe(204);
    expect(channels.map((c) => c.platformUserId)).toEqual(["UC_rye"]);
    expect(env.DB.rows("SELECT id FROM connections")).toHaveLength(1);
    expect(env.DB.rows("SELECT * FROM connection_channels WHERE connection_id = ?", both.id)).toEqual([]);
  });

  /** Posts a small video to a channel through post_media and runs it; returns the Post's status. */
  async function postTo(channel: ChannelSummary): Promise<string> {
    const size = 4096;
    const media = (await (
      await worker.fetch(
        new Request(`${ORIGIN}/api/media`, { method: "POST", headers: { origin: ORIGIN, cookie, "content-type": "video/mp4", "content-length": String(size), "x-filename": "rye.mp4" }, body: new Uint8Array(size) }),
        env,
        createFakeContext(),
      )
    ).json()) as { id: string };
    const answer = await worker.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${TEST_MCP_KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_media", arguments: { mediaId: media.id, channelId: channel.id, fields: { title: "Rye day" } } } }),
      }),
      env,
      createFakeContext(),
    );
    const text = await answer.text();
    const { postId } = JSON.parse(JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!).result.content[0].text) as { postId: string };
    await env.POST.runAlarms();
    const detail = (await (await call("GET", `/api/posts/${postId}`)).json()) as PostDetail;
    return detail.post.status;
  }
});

describe("Channel settings", () => {
  let channel: ChannelSummary;

  beforeEach(async () => {
    await saveApp();
    await connectYouTube();
    [channel] = (await listChannels()) as [ChannelSummary];
  });

  async function patch(body: unknown): Promise<{ status: number; body: ChannelSummary & ApiError }> {
    const response = await call("PATCH", `/api/channels/${channel.id}`, body);
    return { status: response.status, body: (await response.json()) as ChannelSummary & ApiError };
  }

  it("starts unpaused, asking only for the title, public and not made for kids", () => {
    expect(channel).toMatchObject({ isPaused: false, fieldSettings: { mandatory: ["title"], defaults: { privacy: "public", isMadeForKids: false } } });
  });

  it("pauses and resumes a channel, and the dashboard still lists it while paused", async () => {
    const paused = await patch({ isPaused: true });
    const listed = await listChannels();
    const resumed = await patch({ isPaused: false });

    expect(paused.body.isPaused).toBe(true);
    expect(listed.find((c) => c.id === channel.id)?.isPaused).toBe(true);
    expect(resumed.body.isPaused).toBe(false);
  });

  it("saves which fields are mandatory and the defaults of the rest, dropping defaults of mandatory fields", async () => {
    const saved = await patch({
      fieldSettings: { mandatory: ["tags", "title"], defaults: { tags: "ignored", description: "Baked daily.", privacy: "unlisted", categoryId: "26" } },
    });

    expect(saved.status).toBe(200);
    expect((await listChannels()).find((c) => c.id === channel.id)?.fieldSettings).toEqual({
      mandatory: ["title", "tags"],
      defaults: { description: "Baked daily.", privacy: "unlisted", categoryId: "26", isMadeForKids: false },
    });
  });

  it("won't make the title optional", async () => {
    const { status, body } = await patch({ fieldSettings: { mandatory: ["description"], defaults: {} } });

    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: "validation", field: "fieldSettings.mandatory" });
  });

  it.each([
    ["a title, which is always asked for", { title: "Rye day" }, "title"],
    ["tags over 500 characters", { tags: "rye,".repeat(126) }, "tags"],
    ["a visibility YouTube doesn't have", { privacy: "secret" }, "privacy"],
    ["made for kids that isn't true or false", { isMadeForKids: "no" }, "isMadeForKids"],
    ["an unknown category", { categoryId: "999" }, "categoryId"],
    ["a description over 5,000 characters", { description: "a".repeat(5001) }, "description"],
    ["a field YouTube doesn't have", { duration: 3 }, "duration"],
  ])("refuses a default YouTube would refuse: %s", async (_name, defaults, key) => {
    const { status, body } = await patch({ fieldSettings: { mandatory: ["title"], defaults } });

    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: "validation", field: `fieldSettings.defaults.${key}` });
    expect((await listChannels())[0]?.fieldSettings.defaults).toEqual({ privacy: "public", isMadeForKids: false });
  });

  it("records the change in the Activity, saying whether it paused", async () => {
    await patch({ isPaused: true });
    const { items } = (await (await call("GET", "/api/activity")).json()) as { items: ActivityEntry[] };

    expect(items[0]).toMatchObject({ action: "channel_update", target: { kind: "channel", id: channel.id }, detail: { changed: ["isPaused"], isPaused: true } });
  });
});
