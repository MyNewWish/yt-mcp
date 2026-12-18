// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The Activity log: sign-in entries, reading your own history, paging and retention, through the Worker (spec "Activity log").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, Page } from "../../shared/api";
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext, createFakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { ORIGIN, signIn, withGitHubSignIn, withGoogleSignIn } from "../testing/sign-in";

let network: FakeNetwork;

beforeEach(() => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** An env where owner@ and friend@ may sign in with GitHub or Google. */
function createEnv() {
  const env = withGoogleSignIn(withGitHubSignIn(createFakeEnv()));
  env.ALLOWED_EMAILS = "owner@example.com,friend@example.com";
  return env;
}

async function readActivity(env: Env, cookie: string, cursor?: string) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const response = await worker.fetch(new Request(`${ORIGIN}/api/activity${query}`, { headers: { cookie } }), env, createFakeContext());
  return { status: response.status, body: (await response.json()) as Page<ActivityEntry> };
}

describe("sign-in entries", () => {
  it("records a GitHub sign-in with where it came from", async () => {
    const env = createEnv();

    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
    const { body } = await readActivity(env, cookie);

    expect(body.items).toEqual([
      expect.objectContaining({ action: "sign_in", via: "dashboard", clientName: null, outcome: "ok", detail: { signInProvider: "github" } }),
    ]);
    expect(body.nextCursor).toBeNull();
  });

  it("records a Google sign-in with the IP address, country and a shortened user agent", async () => {
    const env = createEnv();
    const userAgent = `Mozilla/5.0 ${"x".repeat(300)}`;

    const { cookie } = await signIn(env, network, {
      provider: "google",
      email: "owner@example.com",
      headers: { "cf-connecting-ip": "203.0.113.7", "user-agent": userAgent },
      country: "NZ",
    });
    const { body } = await readActivity(env, cookie);

    expect(body.items).toEqual([
      expect.objectContaining({ action: "sign_in", detail: { signInProvider: "google" }, ip: "203.0.113.7", country: "NZ", userAgent: userAgent.slice(0, 200) }),
    ]);
  });

  it("records a refused sign-in in the history of the allowed email it named, when that email wasn't verified", async () => {
    const env = createEnv();

    const refused = await signIn(env, network, { provider: "google", email: "friend@example.com", isVerified: false });
    const { cookie } = await signIn(env, network, { provider: "github", email: "friend@example.com" });
    const { body } = await readActivity(env, cookie);

    expect(refused.response.headers.get("location")).toBe("/sign-in?error=not_verified");
    expect(body.items.map((e) => [e.action, e.outcome, e.failure, e.detail])).toEqual([
      ["sign_in", "ok", null, { signInProvider: "github" }],
      ["sign_in_refused", "failed", "not_verified", { signInProvider: "google" }],
    ]);
  });

  it("records nothing anywhere for an email that isn't on the Allowlist", async () => {
    const env = createEnv();

    await signIn(env, network, { provider: "github", email: "stranger@example.net" });
    const { cookie: ownerCookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
    const { cookie: friendCookie } = await signIn(env, network, { provider: "github", email: "friend@example.com" });

    expect((await readActivity(env, ownerCookie)).body.items.map((e) => e.action)).toEqual(["sign_in"]);
    expect((await readActivity(env, friendCookie)).body.items.map((e) => e.action)).toEqual(["sign_in"]);
  });

  it("records a sign-out", async () => {
    const env = createEnv();
    const { cookie: first } = await signIn(env, network, { provider: "github", email: "owner@example.com" });

    const signOut = await worker.fetch(new Request(`${ORIGIN}/api/session/sign-out`, { method: "POST", headers: { cookie: first, origin: ORIGIN } }), env, createFakeContext());
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
    const { body } = await readActivity(env, cookie);

    expect(signOut.status).toBe(204);
    expect(body.items.map((e) => [e.action, e.via, e.outcome])).toEqual([
      ["sign_in", "dashboard", "ok"],
      ["sign_out", "dashboard", "ok"],
      ["sign_in", "dashboard", "ok"],
    ]);
  });
});

describe("reading Activity", () => {
  it("shows each user only their own entries, and pages through them newest first, each once", async () => {
    const env = createEnv();
    // 52 owner sign-ins from numbered addresses, with the friend signing in between.
    for (let i = 1; i <= 52; i++) {
      await signIn(env, network, { provider: "github", email: "owner@example.com", headers: { "cf-connecting-ip": `198.51.100.${i}` } });
      if (i % 20 === 0) await signIn(env, network, { provider: "google", email: "friend@example.com" });
    }
    const { cookie: friendCookie } = await signIn(env, network, { provider: "google", email: "friend@example.com" });
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com", headers: { "cf-connecting-ip": "198.51.100.53" } });

    const first = await readActivity(env, cookie);
    const second = await readActivity(env, cookie, first.body.nextCursor ?? undefined);
    const friend = await readActivity(env, friendCookie);

    expect(first.body.items).toHaveLength(50);
    expect(second.body.nextCursor).toBeNull();
    const ips = [...first.body.items, ...second.body.items].map((e) => e.ip);
    expect(ips).toEqual(Array.from({ length: 53 }, (_, i) => `198.51.100.${53 - i}`));
    expect(friend.body.items).toHaveLength(3);
    expect(friend.body.items.every((e) => e.detail?.signInProvider === "google")).toBe(true);
  });

  it("refuses a user whose email was removed from the Allowlist", async () => {
    const env = createEnv();
    const { cookie } = await signIn(env, network, { provider: "github", email: "friend@example.com" });

    env.ALLOWED_EMAILS = "owner@example.com";
    const { status } = await readActivity(env, cookie);

    expect(status).toBe(401);
  });

  it("refuses a request with no session", async () => {
    const { status } = await readActivity(createEnv(), "");

    expect(status).toBe(401);
  });
});

describe("keeping Activity", () => {
  const DAY_MS = 86_400_000;

  async function runCron(env: Env): Promise<void> {
    await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() } as unknown as ScheduledController, env);
  }

  it("deletes entries older than 90 days on the cron and keeps newer ones", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.UTC(2026, 0, 1);
    const env = createEnv();
    vi.setSystemTime(start);
    await signIn(env, network, { provider: "github", email: "owner@example.com", headers: { "cf-connecting-ip": "192.0.2.1" } });
    vi.setSystemTime(start + 2 * DAY_MS);
    await signIn(env, network, { provider: "github", email: "owner@example.com", headers: { "cf-connecting-ip": "192.0.2.2" } });

    vi.setSystemTime(start + 91 * DAY_MS);
    await runCron(env);
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com", headers: { "cf-connecting-ip": "192.0.2.3" } });
    const { body } = await readActivity(env, cookie);

    expect(body.items.map((e) => e.ip)).toEqual(["192.0.2.3", "192.0.2.2"]);
  });

  it("still signs the user in when the entry can't be written", async () => {
    const env = createEnv();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await worker.fetch(new Request(`${ORIGIN}/api/setup`), env, createFakeContext());
    env.DB.failNext = /INSERT INTO activity/;

    const { response, cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
    const { status, body } = await readActivity(env, cookie);

    expect(response.headers.get("location")).toBe("/");
    expect(status).toBe(200);
    expect(body.items).toEqual([]);
    expect(console.error).toHaveBeenCalledWith("activity entry not recorded", "sign_in", expect.any(Error));
  });
});
