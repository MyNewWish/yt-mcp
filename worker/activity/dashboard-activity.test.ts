// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Activity entries for dashboard actions and AI client approvals, through the Worker (spec "Actions recorded").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ActivityEntry, McpClient, Page, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { createPkceChallenge, createRandomToken } from "../crypto";
import worker from "../index";
import { answerBluesky, BLUESKY_APP_PASSWORD } from "../testing/fake-bluesky";
import { createFakeContext } from "../testing/fake-env";
import { createFakeX } from "../testing/fake-x";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN, signIn } from "../testing/sign-in";

const X_APP = { clientId: "Y2xpZW50LWlkLWZvci14", clientSecret: "client-secret" };
const REDIRECT_URI = "http://127.0.0.1:33418/callback";

let world: PostingHarness;
let ana: AccountSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
});
afterEach(() => vi.unstubAllGlobals());

async function readActivity(): Promise<ActivityEntry[]> {
  return (await world.call<Page<ActivityEntry>>("GET", "/api/activity")).body.items;
}

/** Runs `act` and returns the entries it added, newest first. */
async function recordedBy(act: () => Promise<unknown>): Promise<ActivityEntry[]> {
  const before = new Set((await readActivity()).map((e) => e.id));
  await act();
  return (await readActivity()).filter((e) => !before.has(e.id));
}

async function createDraft(): Promise<PostDetail> {
  return (await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: [ana.id], schedule: { kind: "draft" } })).body;
}

/** A Post whose one Delivery Bluesky refused for good. */
async function createFailedPost(): Promise<PostDetail> {
  answerBluesky(world.network, { onCreate: () => Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 }) });
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: [ana.id], schedule: { kind: "now" } });
  await world.env.DELIVERY.runAlarms({ until: Date.now() + 60_000 });
  answerBluesky(world.network);
  return world.readPost(body.post.id);
}

async function uploadImage(): Promise<Media> {
  const bytes = new Uint8Array(2048).fill(7);
  return (await world.call<Media>("POST", "/api/media", bytes, { "content-type": "image/jpeg", "content-length": "2048", "x-filename": "loaf.jpg" })).body;
}

/** Saves the X app and starts connecting; returns the callback path X's sign-in sends the browser back to. */
async function startConnectingX(): Promise<string> {
  const fakeX = createFakeX();
  for (const [route, handler] of Object.entries(fakeX.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/providers/x/app", { values: X_APP });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/x/connect", {});
  return `/oauth/x/callback?code=auth-code&state=${new URL(body.redirectUrl).searchParams.get("state")}`;
}

function send(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), world.env, createFakeContext());
}

/** Registers an MCP client and opens its approval page; `decide` posts the owner's decision. */
async function startClientApproval(name: string) {
  const registration = await send("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
  });
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT_URI, code_challenge: await createPkceChallenge(createRandomToken()), code_challenge_method: "S256", state: "s" });
  const authorize = await send(`/authorize?${query}`);
  const handle = new URL(authorize.headers.get("location")!, ORIGIN).searchParams.get("handle");
  const consentCookie = authorize.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const { cookie } = await signIn(world.env, world.network, { provider: "github", email: "owner@example.com" });
  return {
    clientId,
    decide: (decision: "approve" | "deny") =>
      send("/api/mcp-consent", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: `${cookie}; ${consentCookie}` }, body: JSON.stringify({ handle, decision }) }),
  };
}

/** One state-changing dashboard route: `setup` prepares, `act` calls the route and returns the one entry it should record. */
interface RecordedRoute {
  route: string;
  setup(): Promise<unknown>;
  act(prepared: unknown): Promise<Partial<ActivityEntry>>;
}

function recorded<S>(route: string, setup: () => Promise<S>, act: (prepared: S) => Promise<Partial<ActivityEntry>>): RecordedRoute {
  return { route, setup, act: act as (prepared: unknown) => Promise<Partial<ActivityEntry>> };
}

const nothing = async () => undefined;

/**
 * Every state-changing dashboard route, each driven through the Worker. A new state-changing route
 * must be added here. Those that record nothing (spec "Not recorded"): POST /api/settings/test-email,
 * PUT /api/media/:mediaId/thumbnail, POST /api/notifications/mark-read and POST /api/budgets/check.
 */
const RECORDED_ROUTES: RecordedRoute[] = [
  recorded("POST /api/posts", nothing, async () => {
    const at = Date.now() + 3_600_000;
    const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: [ana.id], schedule: { kind: "at", at } });
    return { action: "post_create", target: { kind: "post", id: body.post.id, label: null }, detail: { mode: "at", scheduledAt: at, accountIds: [ana.id] } };
  }),
  recorded("PATCH /api/posts/:postId", createDraft, async (draft) => {
    const at = Date.now() + 7_200_000;
    await world.call("PATCH", `/api/posts/${draft.post.id}`, { text: "Rye is back, with seeds", schedule: { kind: "at", at } });
    return { action: "post_update", target: { kind: "post", id: draft.post.id, label: null }, detail: { mode: "at", scheduledAt: at } };
  }),
  recorded("DELETE /api/posts/:postId", createDraft, async (draft) => {
    await world.call("DELETE", `/api/posts/${draft.post.id}`);
    return { action: "post_delete", target: { kind: "post", id: draft.post.id, label: null } };
  }),
  recorded("POST /api/posts/:postId/retry", createFailedPost, async (failed) => {
    await world.call("POST", `/api/posts/${failed.post.id}/retry`, {});
    return { action: "post_retry", target: { kind: "post", id: failed.post.id, label: null }, detail: { deliveryIds: failed.deliveries.map((d) => d.id) } };
  }),
  recorded("POST /api/posts/:postId/duplicate", createDraft, async (draft) => {
    const { body } = await world.call<PostDetail>("POST", `/api/posts/${draft.post.id}/duplicate`, {});
    return { action: "post_duplicate", target: { kind: "post", id: body.post.id, label: null }, detail: { fromPostId: draft.post.id } };
  }),
  recorded("PATCH /api/accounts/:accountId", nothing, async () => {
    await world.call("PATCH", `/api/accounts/${ana.id}`, { label: "Ana's bakery" });
    return { action: "account_update", target: { kind: "account", id: ana.id, label: "Ana's bakery" } };
  }),
  recorded("DELETE /api/accounts/:accountId", nothing, async () => {
    await world.call("DELETE", `/api/accounts/${ana.id}`);
    return { action: "account_remove", target: { kind: "account", id: ana.id, label: ana.label } };
  }),
  recorded("POST /api/providers/:providerId/connect", nothing, async () => {
    const { body } = await world.call<{ accounts: AccountSummary[] }>("POST", "/api/providers/bluesky/connect", { values: { identifier: "ben.bsky.social", appPassword: BLUESKY_APP_PASSWORD } });
    const ben = body.accounts[0]!;
    return { action: "account_connect", target: { kind: "account", id: ben.id, label: ben.label }, detail: { providerId: "bluesky" } };
  }),
  recorded("GET /oauth/:providerId/callback", startConnectingX, async (callbackPath) => {
    await world.call("GET", callbackPath);
    const x = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body.find((a) => a.providerId === "x")!;
    return { action: "account_connect", target: { kind: "account", id: x.id, label: x.label }, detail: { providerId: "x" } };
  }),
  recorded("PUT /api/providers/:providerId/app", nothing, async () => {
    await world.call("PUT", "/api/providers/x/app", { values: X_APP });
    return { action: "provider_app_save", target: { kind: "provider_app", id: "x", label: "X" }, detail: null };
  }),
  recorded("DELETE /api/providers/:providerId/app", nothing, async () => {
    await world.call("DELETE", "/api/providers/x/app");
    return { action: "provider_app_remove", target: { kind: "provider_app", id: "x", label: "X" }, detail: null };
  }),
  recorded("PATCH /api/settings", nothing, async () => {
    await world.call("PATCH", "/api/settings", { timezone: "Europe/Lisbon" });
    return { action: "settings_update", target: { kind: "settings", id: null, label: null }, detail: { settings: ["timezone"] } };
  }),
  recorded("POST /api/media", nothing, async () => {
    const media = await uploadImage();
    return { action: "media_upload", target: { kind: "media", id: media.id, label: null }, detail: { type: "image/jpeg", sizeBytes: 2048 } };
  }),
  recorded("POST /api/mcp-consent", () => startClientApproval("Claude"), async (approval) => {
    await approval.decide("approve");
    return { action: "mcp_client_approve", target: { kind: "mcp_client", id: approval.clientId, label: "Claude" } };
  }),
  recorded(
    "DELETE /api/mcp-clients/:mcpClientId",
    async () => {
      const approval = await startClientApproval("Claude");
      await approval.decide("approve");
      return { clientId: approval.clientId, mcpClientId: (await world.call<McpClient[]>("GET", "/api/mcp-clients")).body[0]!.id };
    },
    async ({ clientId, mcpClientId }) => {
      await world.call("DELETE", `/api/mcp-clients/${mcpClientId}`);
      return { action: "mcp_client_revoke", target: { kind: "mcp_client", id: clientId, label: "Claude" } };
    },
  ),
];

describe("dashboard actions", () => {
  it.each(RECORDED_ROUTES.map((r) => [r.route, r] as const))("%s records exactly one entry", async (_route, { setup, act }) => {
    const prepared = await setup();
    let expected: Partial<ActivityEntry> = {};
    const entries = await recordedBy(async () => {
      expected = await act(prepared);
    });

    expect(entries).toEqual([expect.objectContaining({ ...expected, via: "dashboard", clientName: null, outcome: "ok", failure: null })]);
  });

  it("records nothing when connecting through a network's sign-in starts, only when it completes", async () => {
    await world.call("PUT", "/api/providers/x/app", { values: X_APP });

    const entries = await recordedBy(() => world.call("POST", "/api/providers/x/connect", {}));

    expect(entries).toEqual([]);
  });

  it("never puts a Provider App's values in its entry", async () => {
    const entries = await recordedBy(() => world.call("PUT", "/api/providers/x/app", { values: X_APP }));

    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(X_APP.clientId);
    expect(JSON.stringify(entries)).not.toContain(X_APP.clientSecret);
  });

  it("records nothing when a request is refused before anything changed", async () => {
    const entries = await recordedBy(async () => {
      await world.call("PATCH", `/api/accounts/${ana.id}`, { label: "" });
      await world.call("PATCH", "/api/settings", { timezone: "Mars/Olympus" });
      await world.call("POST", "/api/posts", { text: "", accountIds: [], schedule: { kind: "now" } });
      await world.call("DELETE", "/api/posts/post_missing");
    });

    expect(entries).toEqual([]);
  });

  it("says when an entry's Post or Account no longer exists, so the page doesn't link to it", async () => {
    const kept = await createDraft();
    const deleted = await createDraft();
    await world.call("DELETE", `/api/posts/${deleted.post.id}`);
    await world.call("DELETE", `/api/accounts/${ana.id}`);

    const entries = await readActivity();
    const isDeleted = (kind: string, id: string) => entries.filter((e) => e.target?.kind === kind && e.target.id === id).map((e) => e.isTargetDeleted);

    expect(isDeleted("post", kept.post.id)).toEqual([false]);
    expect(isDeleted("post", deleted.post.id)).toEqual([true, true]);
    expect(isDeleted("account", ana.id)).toContain(true);
    expect(isDeleted("account", ana.id).every(Boolean)).toBe(true);
  });

  it("records a Post published now with every Account it went to", async () => {
    const ben = (await world.call<{ accounts: AccountSummary[] }>("POST", "/api/providers/bluesky/connect", { values: { identifier: "ben.bsky.social", appPassword: BLUESKY_APP_PASSWORD } })).body.accounts[0]!;

    const entries = await recordedBy(() => world.call("POST", "/api/posts", { text: "Rye is back", accountIds: [ana.id, ben.id], schedule: { kind: "now" } }));

    expect(entries).toEqual([expect.objectContaining({ action: "post_create", detail: { mode: "now", accountIds: [ana.id, ben.id] } })]);
  });
});

describe("AI client approvals", () => {
  it("records a denied client by name", async () => {
    const approval = await startClientApproval("Sketchy agent");

    const entries = await recordedBy(() => approval.decide("deny"));

    expect(entries).toEqual([expect.objectContaining({ action: "mcp_client_deny", target: { kind: "mcp_client", id: approval.clientId, label: "Sketchy agent" }, via: "dashboard" })]);
  });
});
