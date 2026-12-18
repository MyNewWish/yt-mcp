// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The smoke script (scripts/smoke-lib.mjs) run against the Worker with fake networks, so it keeps
// working as the app changes: public checks, sign-in, MCP authorisation and one Bluesky post.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import { createFakeContext } from "./fake-env";
import { BLUESKY_APP_PASSWORD } from "./fake-bluesky";
import { createPostingHarness } from "./posting-harness";
import { ORIGIN, signIn } from "./sign-in";

interface SmokeOptions {
  baseUrl: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  session?: string;
  bluesky?: { identifier: string; appPassword: string };
  wait?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}
// A Node script: loaded untyped, its JSDoc types mirrored above.
const { runSmoke } = (await import("../../scripts/smoke-lib.mjs" as string)) as { runSmoke(options: SmokeOptions): Promise<void> };

afterEach(() => vi.unstubAllGlobals());

async function createWorld() {
  const world = await createPostingHarness();
  const { cookie } = await signIn(world.env, world.network, { provider: "github", email: "owner@example.com" });
  // Cloudflare serves the dashboard's files before the Worker runs; stand in for that.
  const fetchWorker = async (url: string, init?: RequestInit) =>
    new URL(url).pathname === "/"
      ? new Response("<!doctype html>", { headers: { "content-type": "text/html" } })
      : worker.fetch(new Request(url, init), world.env, createFakeContext());
  return { world, cookie, fetchWorker };
}

describe("smoke script", () => {
  it("checks the public surface without a session", async () => {
    const { fetchWorker } = await createWorld();
    const lines: string[] = [];

    await runSmoke({ baseUrl: ORIGIN, fetch: fetchWorker, log: (line) => lines.push(line) });

    expect(lines).toEqual(["ok  dashboard and sign-in wall", "ok  MCP OAuth discovery", expect.stringContaining("skipped sign-in")]);
  });

  it("signs in, authorises and revokes an MCP client, and publishes a Bluesky post", async () => {
    const { world, cookie, fetchWorker } = await createWorld();
    const lines: string[] = [];

    await runSmoke({
      baseUrl: ORIGIN,
      fetch: fetchWorker,
      session: cookie,
      bluesky: { identifier: "smoke.bsky.social", appPassword: BLUESKY_APP_PASSWORD },
      wait: async () => {
        await world.env.DELIVERY.runAlarms();
      },
      log: (line) => lines.push(line),
    });

    expect(lines.slice(2)).toEqual([
      "ok  signed in as owner@example.com",
      expect.stringMatching(/^ok {2}MCP: authorised, 10 tools, revoked$/),
      expect.stringMatching(/^ok {2}posted to Bluesky: https:\/\/bsky\.app\/profile\//),
    ]);
    expect(world.countBlueskyCreates()).toBe(1);
    expect((await world.call<unknown[]>("GET", "/api/accounts")).body).toEqual([]);
    expect((await world.call<unknown[]>("GET", "/api/mcp-clients")).body).toEqual([]);
  });

  it("fails with a plain message when the session is wrong", async () => {
    const { fetchWorker } = await createWorld();

    await expect(runSmoke({ baseUrl: ORIGIN, fetch: fetchWorker, session: "fanout_session=nope" })).rejects.toThrow("FANOUT_SESSION didn't sign in");
  });
});
