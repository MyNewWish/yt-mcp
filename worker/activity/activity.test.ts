// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The Activity log: where an entry came from, reading every entry, paging and retention, through the Worker (spec "Activity log").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, Page } from "../../shared/api";
import worker from "../index";
import { createDashboardCaller, createOwnerCookie, ORIGIN, OWNER_EMAIL, type ApiCaller } from "../testing/api-client";
import { createFakeContext, createFakeEnv, TEST_MCP_KEY, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";
import { runUpkeep } from "../testing/run-upkeep";

let env: FakeEnv;
let call: ApiCaller;

beforeEach(() => {
  vi.stubGlobal("fetch", createFakeNetwork().fetch);
  env = createFakeEnv();
  call = createDashboardCaller(env);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function readActivity(cursor?: string): Promise<Page<ActivityEntry>> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return (await call<Page<ActivityEntry>>("GET", `/api/activity${query}`)).body;
}

/** A dashboard change that records one entry, sent from this IP address. */
function changeSettings(ip: string): Promise<unknown> {
  return call("PATCH", "/api/settings", { timezone: "Europe/Lisbon" }, { "cf-connecting-ip": ip });
}

/** One MCP tool call over JSON-RPC, as claude-code sends it. */
async function callMcpTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const request = new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TEST_MCP_KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "claude-code/2.1.0 (cli)" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await (await worker.fetch(request, env, createFakeContext())).text();
  // The answer may come as one server-sent event.
  const json = JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!) as { result: { content: { text: string }[] } };
  return JSON.parse(json.result.content[0]!.text);
}

/** An upload through a create_media_upload URL, which records one MCP entry, sent from this IP address. */
async function uploadOverMcp(ip: string): Promise<Response> {
  const upload = (await callMcpTool("create_media_upload", { filename: "loaf.png", contentType: "image/png", sizeBytes: 4 })) as { uploadUrl: string; headers: Record<string, string> };
  const request = new Request(upload.uploadUrl, { method: "PUT", headers: { ...upload.headers, "cf-connecting-ip": ip }, body: new Uint8Array(4) });
  return worker.fetch(request, env, createFakeContext());
}

describe("where an entry came from", () => {
  it("records a dashboard change with the signed-in email, the IP address, country and a shortened user agent", async () => {
    const userAgent = `Mozilla/5.0 ${"x".repeat(300)}`;
    const request = new Request(`${ORIGIN}/api/settings`, {
      method: "PATCH",
      headers: { origin: ORIGIN, cookie: await createOwnerCookie(env), "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", "user-agent": userAgent },
      body: JSON.stringify({ timezone: "Europe/Lisbon" }),
    });
    // Cloudflare sets the country on request.cf.
    Object.assign(request, { cf: { country: "NZ" } });

    await worker.fetch(request, env, createFakeContext());

    expect((await readActivity()).items).toEqual([
      expect.objectContaining({ action: "settings_update", email: OWNER_EMAIL, via: "dashboard", clientId: null, clientName: null, ip: "203.0.113.7", country: "NZ", userAgent: userAgent.slice(0, 200) }),
    ]);
  });
});

describe("reading Activity", () => {
  it("lists every entry, dashboard and MCP together, newest first, a page at a time, each once", async () => {
    for (let i = 1; i <= 53; i++) {
      const ip = `198.51.100.${i}`;
      if (i % 2 === 0) await uploadOverMcp(ip);
      else await changeSettings(ip);
    }

    const first = await readActivity();
    const second = await readActivity(first.nextCursor ?? undefined);
    const entries = [...first.items, ...second.items];

    expect(first.items).toHaveLength(50);
    expect(second.nextCursor).toBeNull();
    expect(entries.map((e) => e.ip)).toEqual(Array.from({ length: 53 }, (_, i) => `198.51.100.${53 - i}`));
    expect(entries.map((e) => e.via)).toEqual(Array.from({ length: 53 }, (_, i) => ((53 - i) % 2 === 0 ? "mcp" : "dashboard")));
    expect(entries[1]).toMatchObject({ action: "media_upload", clientName: "claude-code/2.1.0", outcome: "ok" });
  });
});

describe("keeping Activity", () => {
  const DAY_MS = 86_400_000;

  it("deletes entries older than 90 days on the cron and keeps newer ones", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.UTC(2026, 0, 1);
    vi.setSystemTime(start);
    await changeSettings("192.0.2.1");
    vi.setSystemTime(start + 2 * DAY_MS);
    await changeSettings("192.0.2.2");

    vi.setSystemTime(start + 91 * DAY_MS);
    await runUpkeep(env);
    await changeSettings("192.0.2.3");

    expect((await readActivity()).items.map((e) => e.ip)).toEqual(["192.0.2.3", "192.0.2.2"]);
  });

  it("still makes the change when the entry can't be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await readActivity();
    env.DB.failNext = /INSERT INTO activity/;

    const response = await call("PATCH", "/api/settings", { timezone: "Europe/Lisbon" });
    const settings = await call<{ timezone: string }>("GET", "/api/settings");

    expect(response.status).toBe(200);
    expect(settings.body.timezone).toBe("Europe/Lisbon");
    expect((await readActivity()).items).toEqual([]);
    expect(console.error).toHaveBeenCalledWith("activity entry not recorded", "settings_update", expect.any(Error));
  });
});
