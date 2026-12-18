// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { describe, expect, it } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { runStep } from "../../scheduler/run-step";
import { createFakeNetwork } from "../../testing/fake-network";
import { describeProviderContract, type Routes } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { blueskyProvider } from "./bluesky";

const PDS = "https://bsky.social";
const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";

/** A JWT whose payload carries `exp`, like Bluesky's access tokens. */
function createJwt(expiresInMs: number): string {
  const payload = btoa(JSON.stringify({ exp: Math.floor((Date.now() + expiresInMs) / 1000) })).replace(/=+$/, "");
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
}

const account: AccountRecord = {
  id: "acc_bsky" as AccountId,
  providerId: "bluesky",
  platformUserId: DID,
  label: "Personal",
  username: "ana.bsky.social",
  displayName: "Ana",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: createJwt(3_600_000), refreshToken: createJwt(86_400_000), expiresAt: null, refreshExpiresAt: null, secret: "app-pass-word" },
  meta: { service: PDS, identifier: "ana.bsky.social" },
};

const CREATE_RECORD = `POST ${PDS}/xrpc/com.atproto.repo.createRecord`;
/** Record keys the fake server holds, so getRecord finds what createRecord made. */
const createdRkeys = new Set<string>();
const created = (request: Request) =>
  request.json().then((body) => {
    const { rkey } = body as { rkey: string };
    createdRkeys.add(rkey);
    return Response.json({ uri: `at://${DID}/app.bsky.feed.post/${rkey}`, cid: "cid1" });
  });
const findRecord = (request: Request) => {
  const rkey = new URL(request.url).searchParams.get("rkey") ?? "";
  return createdRkeys.has(rkey) ? Response.json({ uri: `at://${DID}/app.bsky.feed.post/${rkey}` }) : Response.json({ error: "RecordNotFound" }, { status: 400 });
};

const textRoutes: Routes = { [CREATE_RECORD]: created, [`GET ${PDS}/xrpc/com.atproto.repo.getRecord`]: findRecord };

describeProviderContract({
  provider: blueskyProvider,
  app: {},
  account,
  connect: {
    values: { identifier: "@ana.bsky.social", appPassword: "app-pass-word" },
    routes: {
      [`POST ${PDS}/xrpc/com.atproto.server.createSession`]: () =>
        Response.json({ accessJwt: createJwt(3_600_000), refreshJwt: createJwt(86_400_000), did: DID, handle: "ana.bsky.social" }),
      [`GET ${PDS}/xrpc/app.bsky.actor.getProfile`]: () => Response.json({ displayName: "Ana", avatar: "https://cdn.bsky.app/a.jpg" }),
    },
  },
  textPost: { text: "Fresh rye loaves this Saturday https://ryeandco.example #bread", media: [], options: {}, routes: textRoutes },
  imagePost: {
    text: "Three loaves",
    media: [createTestMedia({ type: "image/jpeg" }, "m1"), createTestMedia({ type: "image/png" }, "m2")],
    options: {},
    routes: { ...textRoutes, [`POST ${PDS}/xrpc/com.atproto.repo.uploadBlob`]: () => Response.json({ blob: { $type: "blob", ref: { $link: "b" }, mimeType: "image/jpeg", size: 1024 } }) },
  },
  videoPost: {
    text: "Shaping rye",
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 4096 })],
    options: {},
    interruptedRoute: "POST https://video.bsky.app/xrpc/app.bsky.video.uploadVideo",
    routes: {
      ...textRoutes,
      [`GET https://plc.directory/${DID}`]: () =>
        Response.json({ service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://morel.us-east.host.bsky.network" }] }),
      [`GET ${PDS}/xrpc/com.atproto.server.getServiceAuth`]: () => Response.json({ token: "service-token" }),
      "POST https://video.bsky.app/xrpc/app.bsky.video.uploadVideo": () => Response.json({ jobId: "job1", state: "JOB_STATE_CREATED" }),
      "GET https://video.bsky.app/xrpc/app.bsky.video.getJobStatus": () =>
        Response.json({ jobStatus: { jobId: "job1", state: "JOB_STATE_COMPLETED", blob: { $type: "blob", ref: { $link: "v" }, mimeType: "video/mp4", size: 4096 } } }),
    },
  },
  createPostRoute: CREATE_RECORD,
  unauthorizedResponse: () => Response.json({ error: "AuthenticationRequired", message: "Invalid identifier or password" }, { status: 401 }),
  rejectedResponse: () => Response.json({ error: "InvalidRequest", message: "Invalid app.bsky.feed.post record" }, { status: 400 }),
});

describe("Bluesky specifics", () => {
  function context(routes: Routes) {
    const network = createFakeNetwork(routes);
    const saved: unknown[] = [];
    return { network, saved, ctx: { app: {}, account: structuredClone(account), fetch: network.fetch, saveTokens: async (t: unknown) => void saved.push(t), now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "Bluesky") } };
  }

  /** Runs Steps the way the scheduler does, until the Provider stops waiting. */
  async function publish(ctx: ReturnType<typeof context>["ctx"], text: string, maxStepCount = 10) {
    let state = {};
    for (let stepNumber = 1; stepNumber <= maxStepCount; stepNumber++) {
      const result = await runStep(blueskyProvider, ctx, { text, media: [], options: {}, state, stepNumber });
      if (result.kind !== "wait") return result;
      state = result.state;
    }
    throw new Error("Still waiting");
  }

  it("turns links, mentions and hashtags into facets with UTF-8 byte offsets", async () => {
    const { ctx } = context({ [`GET ${PDS}/xrpc/com.atproto.identity.resolveHandle`]: () => Response.json({ did: "did:plc:ben" }) });

    const first = await runStep(blueskyProvider, ctx, { text: "Café 🍞 with @ben.bsky.social https://rye.example #bread", media: [], options: {}, state: {}, stepNumber: 1 });
    const record = first.kind === "wait" ? (first.state.post as { record: { facets: unknown } }).record : null;

    expect(record?.facets).toEqual([
      { index: { byteStart: 16, byteEnd: 32 }, features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:ben" }] },
      { index: { byteStart: 33, byteEnd: 52 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://rye.example" }] },
      { index: { byteStart: 53, byteEnd: 59 }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "bread" }] },
    ]);
  });

  it("rejects text over Bluesky's 3,000-byte limit before calling the network", () => {
    // 150 family emoji: 150 characters, but 25 bytes each.
    const problems = blueskyProvider.validatePost?.({ text: "👨‍👩‍👧‍👦".repeat(150), media: [], options: {} });

    expect(problems).toEqual(["This post is 3750 bytes; Bluesky allows 3000. Shorten it (emoji take several bytes each)."]);
  });

  it("checks whether an unconfirmed create landed before sending it again", async () => {
    let createCount = 0;
    const { ctx } = context({
      ...textRoutes,
      [CREATE_RECORD]: async (request) => {
        createCount++;
        await created(request);
        return new Response("bad gateway", { status: 502 });
      },
    });

    const result = await publish(ctx, "hi");

    expect(result).toMatchObject({ kind: "done", url: expect.stringMatching(/^https:\/\/bsky\.app\/profile\/ana\.bsky\.social\/post\//) });
    expect(createCount).toBe(1);
  });

  it("refreshes an expired session without logging in again, and saves the new login", async () => {
    let createCount = 0;
    const { network, saved, ctx } = context({
      ...textRoutes,
      [CREATE_RECORD]: (request) => (++createCount === 1 ? Response.json({ error: "ExpiredToken" }, { status: 400 }) : created(request)),
      [`POST ${PDS}/xrpc/com.atproto.server.refreshSession`]: () => Response.json({ accessJwt: createJwt(3_600_000), refreshJwt: createJwt(86_400_000) }),
    });

    const result = await publish(ctx, "hi");

    expect(result.kind).toBe("done");
    expect(saved).toHaveLength(1);
    expect(network.requests.some((r) => r.url.pathname.endsWith("createSession"))).toBe(false);
  });

  it("logs in again with the stored app password when the refresh token is dead too", async () => {
    let createCount = 0;
    const { network, ctx } = context({
      ...textRoutes,
      [CREATE_RECORD]: (request) => (++createCount === 1 ? Response.json({ error: "ExpiredToken" }, { status: 400 }) : created(request)),
      [`POST ${PDS}/xrpc/com.atproto.server.refreshSession`]: () => Response.json({ error: "ExpiredToken" }, { status: 400 }),
      [`POST ${PDS}/xrpc/com.atproto.server.createSession`]: () =>
        Response.json({ accessJwt: createJwt(3_600_000), refreshJwt: createJwt(86_400_000), did: DID, handle: "ana.bsky.social" }),
    });

    const result = await publish(ctx, "hi");

    expect(result.kind).toBe("done");
    expect(network.requests.filter((r) => r.url.pathname.endsWith("createSession"))).toHaveLength(1);
  });
});
