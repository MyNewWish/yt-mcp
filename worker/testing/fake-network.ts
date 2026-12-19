// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The faked outbound fetch for the Worker seam: answers by "METHOD https://host/path" and records every
 * request. Install it with `vi.stubGlobal("fetch", network.fetch)`.
 */

/** Answers one route; may read the request. */
export type FakeHandler = (request: Request) => Response | Promise<Response>;

/** A request the Worker made, with its body read as text. */
export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
}

/** A fake network with a route table and a log. */
export interface FakeNetwork {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  /** Adds or replaces the answer for "METHOD https://host/path" (query ignored; `*` matches one path segment). */
  on(route: string, handler: FakeHandler): void;
}

/** The handler of a route whose `*` path segments match the request, as in "POST https://host/upload/{star}/append". */
function findWildcardHandler(table: Map<string, FakeHandler>, route: string): FakeHandler | undefined {
  for (const [pattern, handler] of table) if (pattern.includes("*") && matchesRoute(pattern, route)) return handler;
  return undefined;
}

/** Whether "METHOD https://host/path" matches a route, where `*` stands for one path segment. */
export function matchesRoute(pattern: string, route: string): boolean {
  const parts = route.split("/");
  const patternParts = pattern.split("/");
  return patternParts.length === parts.length && patternParts.every((part, index) => part === "*" || part === parts[index]);
}

/** Creates a fake network; an unknown route throws, so tests see every call the Worker makes. */
export function createFakeNetwork(routes: Record<string, FakeHandler> = {}): FakeNetwork {
  const table = new Map(Object.entries(routes));
  const requests: RecordedRequest[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.clone().text();
    requests.push({ method: request.method, url, headers: request.headers, body });
    const route = `${request.method} ${url.origin}${url.pathname}`;
    const handler = table.get(route) ?? findWildcardHandler(table, route);
    if (!handler) throw new Error(`Unexpected request: ${route}`);
    return handler(request);
  }) as typeof fetch;
  return { fetch: fakeFetch, requests, on: (route, handler) => void table.set(route, handler) };
}
