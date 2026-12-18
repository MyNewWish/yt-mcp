// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// LinkedIn through the Delivery object (seam 1): guarded creates on a network that can't be asked, and resumed uploads.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { createFakeLinkedIn, LINKEDIN_API, LINKEDIN_CREATE_POST, LINKEDIN_PART_UPLOAD } from "../testing/fake-linkedin";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;
let world: PostingHarness;
let member: AccountSummary;
const fakeLinkedIn = createFakeLinkedIn();
/** How the next creates go: "drop" loses the connection after LinkedIn posted; "busy" is a 429. */
let answers: ("drop" | "busy")[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  fakeLinkedIn.reset();
  answers = [];
  for (const [route, handler] of Object.entries(fakeLinkedIn.routes)) world.network.on(route, handler);
  world.network.on(LINKEDIN_CREATE_POST, async (request) => {
    const answer = answers.shift();
    if (answer === "busy") return Response.json({ status: 429, message: "Resource level throttle limit for calls to this resource is reached." }, { status: 429 });
    const created = await fakeLinkedIn.routes[LINKEDIN_CREATE_POST]!(request);
    if (answer === "drop") throw new TypeError("Network connection lost.");
    return created;
  });
  await world.call("PUT", "/api/providers/linkedin/app", { values: { clientId: "86abcdefgh", clientSecret: "li-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/linkedin/connect", {});
  await world.call("GET", `/oauth/linkedin/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  member = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body[0]!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function publishNow(mediaIds: string[] = []): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", mediaIds, accountIds: [member.id], schedule: { kind: "now" } });
  return body;
}

async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

describe("a create whose outcome is unknown", () => {
  it("fails at once and asks the user to check, instead of retrying into a duplicate", async () => {
    answers = ["drop"];
    const created = await publishNow();

    await advanceTo(Date.now() + 60 * MINUTE_MS);
    const detail = await world.readPost(created.post.id);

    expect(fakeLinkedIn.posts).toHaveLength(1);
    expect(detail.deliveries[0]).toMatchObject({ status: "failed", autoRetryCount: 0, error: { message: expect.stringContaining("Check LinkedIn (personal) before you retry"), isRetryable: false } });
  });

  it("sends again when the user retries after checking", async () => {
    answers = ["drop"];
    const created = await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);

    await world.call("POST", `/api/posts/${created.post.id}/retry`, {});
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(created.post.id)).deliveries[0]?.status).toBe("published");
    expect(fakeLinkedIn.posts).toHaveLength(2);
  });
});

it("retries a create LinkedIn refused for now, and posts once", async () => {
  answers = ["busy"];
  const created = await publishNow();

  await advanceTo(Date.now() + 10 * MINUTE_MS);

  expect((await world.readPost(created.post.id)).deliveries[0]?.status).toBe("published");
  expect(fakeLinkedIn.posts).toHaveLength(1);
});

it("resumes an interrupted video upload on the automatic retry instead of starting over", async () => {
  const sizeBytes = 9 * 1024 * 1024;
  const { body: video } = await world.call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": "video/mp4", "content-length": String(sizeBytes), "x-filename": "shaping.mp4" });
  let partCount = 0;
  world.network.on(LINKEDIN_PART_UPLOAD, (request) => (++partCount === 2 ? new Response("upstream unavailable", { status: 503 }) : fakeLinkedIn.routes[LINKEDIN_PART_UPLOAD]!(request)));
  const created = await publishNow([video.id]);

  await advanceTo(Date.now() + 10 * MINUTE_MS);
  const initializeCount = world.network.requests.filter((r) => r.url.href === `${LINKEDIN_API}/rest/videos?action=initializeUpload`).length;

  expect((await world.readPost(created.post.id)).deliveries[0]?.status).toBe("published");
  expect(initializeCount).toBe(1);
  // Three parts; the interrupted Step's are sent again (one before the failure, one that failed).
  expect(partCount).toBe(5);
});
