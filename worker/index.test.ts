// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expect, it } from "vitest";
import { createDashboardCaller, ORIGIN } from "./testing/api-client";
import { createFakeEnv, fetchApp } from "./testing/fake-env";

/** The app, as the Node server builds and starts it. */
async function loadWorker() {
  return { fetch: fetchApp };
}

function buildRequest(path: string): Request {
  return new Request(`${ORIGIN}${path}`);
}

describe("the app", () => {
  it("answers an unknown route with a not_found error and the security headers", async () => {
    const worker = await loadWorker();
    const response = await worker.fetch(buildRequest("/auth/nothing-here"), createFakeEnv());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "No such route.", field: null } });
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });
});

describe("who the app answers", () => {
  it.each(["http://localhost:8787", "http://127.0.0.1:8787", "http://host.docker.internal:8787"])("answers a request addressed to %s", async (origin) => {
    const worker = await loadWorker();

    const response = await worker.fetch(new Request(`${origin}/api/setup`), createFakeEnv());

    expect(response.status).toBe(200);
  });

  it.each(["https://evil.example/api/bootstrap", "http://attacker.example:8787/api/setup", "http://attacker.example:8787/mcp"])("refuses %s, as it isn't addressed to this machine", async (url) => {
    const worker = await loadWorker();

    const response = await worker.fetch(new Request(url), createFakeEnv());

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  it("refuses a dashboard change from another site, or with an empty Origin, and allows its own", async () => {
    const call = createDashboardCaller(createFakeEnv());

    const foreign = await call("POST", "/api/connectors/youtube/connect", {}, { origin: "https://evil.example" });
    const empty = await call("POST", "/api/connectors/youtube/connect", {}, { origin: "" });
    const own = await call("POST", "/api/connectors/youtube/connect", {});

    expect(foreign.status).toBe(403);
    expect(empty.status).toBe(403);
    expect(own.status).not.toBe(403);
  });
});
