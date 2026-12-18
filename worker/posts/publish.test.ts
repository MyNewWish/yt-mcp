// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Publishing a text post now, through the Worker and the Delivery alarms (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, Page, PostDetail, PostSummary } from "../../shared/api";
import type { ApiError } from "../../shared/api";
import type { ApiCaller } from "../testing/api-client";
import { createSignedInCaller } from "../testing/api-client";
import { answerBluesky, BLUESKY_APP_PASSWORD, BLUESKY_CREATE_RECORD, type FakeBluesky } from "../testing/fake-bluesky";
import { createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";

let env: FakeEnv;
let network: FakeNetwork;
let call: ApiCaller;
let bluesky: FakeBluesky;

beforeEach(async () => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  env = createFakeEnv();
  call = await createSignedInCaller(env, network);
  bluesky = answerBluesky(network);
});
afterEach(() => vi.unstubAllGlobals());

async function connectBluesky(handle: string): Promise<AccountSummary> {
  const { body } = await call<{ accounts: AccountSummary[] }>("POST", "/api/providers/bluesky/connect", { values: { identifier: handle, appPassword: BLUESKY_APP_PASSWORD } });
  return body.accounts[0]!;
}

async function publishNow(text: string, accounts: AccountSummary[]): Promise<PostDetail> {
  const { status, body } = await call<PostDetail>("POST", "/api/posts", { text, accountIds: accounts.map((a) => a.id), schedule: { kind: "now" } });
  expect(status).toBe(200);
  return body;
}

async function readPost(id: string): Promise<PostDetail> {
  return (await call<PostDetail>("GET", `/api/posts/${id}`)).body;
}

function countCreates(): number {
  return network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === BLUESKY_CREATE_RECORD).length;
}

describe("publishing a text post now", () => {
  it("posts to two Bluesky accounts and records where each went", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    const studio = await connectBluesky("studio.bsky.social");

    const created = await publishNow("Fresh rye loaves this Saturday", [ana, studio]);
    await env.DELIVERY.runAlarms();
    const { post, deliveries, events } = await readPost(created.post.id);

    expect(created.post.status).toBe("publishing");
    expect(created.deliveries.map((d) => d.status)).toEqual(["pending", "pending"]);
    expect(post).toMatchObject({ status: "published", publishedAt: expect.any(Number) });
    expect(deliveries.map((d) => [d.accountId, d.status, d.attemptCount])).toEqual([
      [ana.id, "published", 1],
      [studio.id, "published", 1],
    ]);
    expect(deliveries.every((d) => d.url?.startsWith("https://bsky.app/profile/"))).toBe(true);
    expect(bluesky.posts.map((p) => [p.repo, p.text])).toEqual(
      expect.arrayContaining([
        ["did:plc:ana", "Fresh rye loaves this Saturday"],
        ["did:plc:studio", "Fresh rye loaves this Saturday"],
      ]),
    );
    expect(events.map((e) => e.type)).toEqual(["created", "publishing", "published", "published"]);
  });

  it("never posts again when the database fails right after Bluesky accepted the post", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    bluesky = answerBluesky(network, {
      onCreate: async (request) => {
        env.DB.failNext = /^UPDATE deliveries/;
        return bluesky.create(request);
      },
    });

    const created = await publishNow("Only once", [ana]);
    await env.DELIVERY.runAlarms();
    const { post, deliveries } = await readPost(created.post.id);

    expect(countCreates()).toBe(1);
    expect(bluesky.posts).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ status: "published", platformPostId: expect.stringContaining("did:plc:ana") });
    expect(post.status).toBe("published");
  });

  it("checks before re-sending when Bluesky's answer was lost, and keeps that check across a database outage", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    let createCount = 0;
    bluesky = answerBluesky(network, {
      onCreate: async (request) => {
        createCount++;
        await bluesky.create(request);
        // The post landed, but the answer never arrived; then the database blips while the wait is saved.
        env.DB.failNext = /^UPDATE deliveries/;
        return new Response("bad gateway", { status: 502 });
      },
    });

    const created = await publishNow("Lost answer", [ana]);
    await env.DELIVERY.runAlarms();
    const { deliveries } = await readPost(created.post.id);

    expect(createCount).toBe(1);
    expect(bluesky.posts).toHaveLength(1);
    expect(deliveries[0]?.status).toBe("published");
  });

  it("re-arms itself when the database is down, and publishes once it is back", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    const created = await publishNow("Patience", [ana]);
    const deliveryId = created.deliveries[0]!.id;

    env.DB.failNext = /^SELECT \* FROM deliveries WHERE id/;
    await env.DELIVERY.runAlarms({ until: Date.now() });

    expect(countCreates()).toBe(0);
    expect(env.DELIVERY.readAlarm(deliveryId)).toBeGreaterThan(Date.now());
    await env.DELIVERY.runAlarms();
    expect((await readPost(created.post.id)).post.status).toBe("published");
  });

  it("fails a Delivery whose login is dead, asks for a reconnect, and still publishes the others", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    const studio = await connectBluesky("studio.bsky.social");
    bluesky = answerBluesky(network, {
      onCreate: async (request) => {
        const { repo } = (await request.clone().json()) as { repo: string };
        if (repo === "did:plc:studio") return Response.json({ error: "AccountTakedown", message: "Account has been taken down" }, { status: 400 });
        return bluesky.create(request);
      },
    });

    const created = await publishNow("Half and half", [ana, studio]);
    await env.DELIVERY.runAlarms();
    const { post, deliveries, events } = await readPost(created.post.id);
    const accounts = (await call<AccountSummary[]>("GET", "/api/accounts")).body;

    expect(post.status).toBe("partial");
    expect(deliveries.find((d) => d.accountId === studio.id)).toMatchObject({
      status: "failed",
      retryBlock: "needs_reconnect",
      error: { message: expect.stringContaining("taken down"), needsReconnect: true },
    });
    expect(accounts.find((a) => a.id === studio.id)?.status).toBe("needs_reconnect");
    expect(events.map((e) => e.type)).toContain("failed");
  });
});

describe("disconnecting an account", () => {
  it("stops its unfinished Deliveries and says why, leaving other accounts' Deliveries alone", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    const studio = await connectBluesky("studio.bsky.social");
    const created = await publishNow("Before you go", [ana, studio]);

    expect((await call("DELETE", `/api/accounts/${studio.id}`)).status).toBe(204);
    await env.DELIVERY.runAlarms();
    const { post, deliveries } = await readPost(created.post.id);

    expect(bluesky.posts.map((p) => p.repo)).toEqual(["did:plc:ana"]);
    expect(deliveries.find((d) => d.accountId === studio.id)).toMatchObject({ status: "failed", error: { message: "The account was disconnected." } });
    expect(post.status).toBe("partial");
  });
});

describe("checking a post before it is accepted", () => {
  it("refuses text longer than a chosen Provider allows, naming the Provider", async () => {
    const ana = await connectBluesky("ana.bsky.social");

    const { status, body } = await call<ApiError>("POST", "/api/posts", { text: "a".repeat(301), accountIds: [ana.id], schedule: { kind: "now" } });

    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: "validation", field: "text", message: expect.stringContaining("Bluesky") });
  });

  it("asks for text and for at least one account", async () => {
    const ana = await connectBluesky("ana.bsky.social");

    const empty = await call<ApiError>("POST", "/api/posts", { text: "  ", accountIds: [ana.id], schedule: { kind: "now" } });
    const nobody = await call<ApiError>("POST", "/api/posts", { text: "hi", accountIds: [], schedule: { kind: "now" } });
    const stranger = await call<ApiError>("POST", "/api/posts", { text: "hi", accountIds: ["acc_nope"], schedule: { kind: "now" } });

    expect(empty.body.error).toMatchObject({ code: "validation", field: "text" });
    expect(nobody.body.error).toMatchObject({ code: "validation", field: "accountIds" });
    expect(stranger.body.error).toMatchObject({ code: "validation", field: "accountIds" });
  });

  it("refuses an account that must be reconnected first", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    env.DB.rows("UPDATE accounts SET status = 'needs_reconnect' RETURNING id");

    const { status, body } = await call<ApiError>("POST", "/api/posts", { text: "hi", accountIds: [ana.id], schedule: { kind: "now" } });

    expect(status).toBe(409);
    expect(body.error.code).toBe("needs_reconnect");
  });
});

describe("the posts list", () => {
  it("lists posts newest first, a page at a time, with each Delivery's state", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    for (const text of ["first", "second", "third"]) await publishNow(text, [ana]);
    await env.DELIVERY.runAlarms();

    const page1 = (await call<Page<PostSummary>>("GET", "/api/posts?limit=2")).body;
    const page2 = (await call<Page<PostSummary>>("GET", `/api/posts?limit=2&cursor=${page1.nextCursor}`)).body;
    const published = (await call<Page<PostSummary>>("GET", "/api/posts?status=published")).body;

    expect(page1.items.map((p) => p.text)).toEqual(["third", "second"]);
    expect(page2).toMatchObject({ items: [expect.objectContaining({ text: "first" })], nextCursor: null });
    expect(page1.items[0]?.deliveries).toEqual([expect.objectContaining({ accountId: ana.id, providerId: "bluesky", status: "published" })]);
    expect(published.items).toHaveLength(3);
  });

  it("deletes a post from Fanout and stops its Deliveries", async () => {
    const ana = await connectBluesky("ana.bsky.social");
    const created = await publishNow("Never mind", [ana]);

    const removed = await call("DELETE", `/api/posts/${created.post.id}`);
    await env.DELIVERY.runAlarms();
    const missing = await call("GET", `/api/posts/${created.post.id}`);

    expect(removed.status).toBe(204);
    expect(missing.status).toBe(404);
    expect(countCreates()).toBe(0);
  });
});
