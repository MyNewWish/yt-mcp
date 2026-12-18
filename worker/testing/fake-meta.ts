// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A fake Meta container API (Threads, Instagram): containers that process (videos take one extra
 * check), a publish that marks its container PUBLISHED, permalinks, and the publishing limit.
 */
import type { Routes } from "./provider-contract";

/** How one network names its container API. */
export interface FakeContainerApiShape {
  /** e.g. https://graph.threads.net/v1.0 */
  api: string;
  createPath: string;
  publishPath: string;
  limitPath: string;
  statusField: string;
  permalinkBase: string;
  /** Posts a day the network allows. */
  quotaTotal: number;
}

/** A container the fake holds. */
interface FakeContainer {
  body: Record<string, string>;
  status: "IN_PROGRESS" | "FINISHED" | "PUBLISHED";
}

/** The fake: its routes, what it holds, and the profile's usage of the publishing limit. */
export interface FakeContainerApi {
  routes: Routes;
  containers: Map<string, FakeContainer>;
  posts: { id: string; containerId: string; body: Record<string, string> }[];
  quotaUsage: number;
  reset(): void;
}

export function createFakeContainerApi(shape: FakeContainerApiShape): FakeContainerApi {
  let nextId = 1;
  const fake: FakeContainerApi = {
    routes: {},
    containers: new Map(),
    posts: [],
    quotaUsage: 0,
    reset: () => {
      fake.containers.clear();
      fake.posts.length = 0;
      fake.quotaUsage = 0;
    },
  };
  const readForm = async (request: Request) => Object.fromEntries(new URLSearchParams(await request.text()));
  fake.routes = {
    [`POST ${shape.api}/*/${shape.createPath}`]: async (request) => {
      const body = await readForm(request);
      const id = `1790000000${nextId++}`;
      fake.containers.set(id, { body, status: body.media_type === "VIDEO" || body.media_type === "REELS" ? "IN_PROGRESS" : "FINISHED" });
      return Response.json({ id });
    },
    [`POST ${shape.api}/*/${shape.publishPath}`]: async (request) => {
      const { creation_id: containerId = "" } = await readForm(request);
      const container = fake.containers.get(containerId);
      if (!container || container.status !== "FINISHED") return Response.json({ error: { message: "The media is not ready for publishing", code: 9007 } }, { status: 400 });
      container.status = "PUBLISHED";
      const id = `1800000000${nextId++}`;
      fake.posts.push({ id, containerId, body: container.body });
      fake.quotaUsage++;
      return Response.json({ id });
    },
    [`GET ${shape.api}/*/${shape.limitPath}`]: () => Response.json({ data: [{ quota_usage: fake.quotaUsage, config: { quota_total: shape.quotaTotal, quota_duration: 86400 } }] }),
    [`GET ${shape.api}/*`]: (request) => {
      const url = new URL(request.url);
      const id = url.pathname.split("/").at(-1) ?? "";
      if (url.searchParams.get("fields")?.includes("permalink")) return Response.json({ id, permalink: `${shape.permalinkBase}/${id}` });
      const container = fake.containers.get(id);
      if (!container) return Response.json({ error: { message: "Unsupported get request", code: 100 } }, { status: 400 });
      const status = container.status;
      // A video is still processing on its first check.
      if (status === "IN_PROGRESS") container.status = "FINISHED";
      return Response.json({ id, [shape.statusField]: status });
    },
  };
  return fake;
}
