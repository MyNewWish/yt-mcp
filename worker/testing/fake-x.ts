// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** A fake X: the login, media uploads, posts, and the account's recent posts (filtered by start_time). */
import type { Routes } from "./provider-contract";

export const X_API = "https://api.x.com/2";
/** The request that creates a post. */
export const X_CREATE_POST = `POST ${X_API}/tweets`;
export const X_USER_ID = "2244994945";

/** A post the fake holds. */
export interface FakeXPost {
  id: string;
  text: string;
  mediaIds: string[];
  createdAt: number;
}

/** The fake X: its routes, what it holds, and a way to start empty. */
export interface FakeX {
  routes: Routes;
  posts: FakeXPost[];
  /** Media ids uploaded, in order. */
  uploads: string[];
  /** Refresh tokens used, in order. */
  renewals: string[];
  reset(): void;
}

/** Builds a fake X; `reset()` it between tests so earlier posts aren't found. */
export function createFakeX(): FakeX {
  const fake: FakeX = { routes: {}, posts: [], uploads: [], renewals: [], reset: () => {} };
  let tokenCount = 0;
  fake.reset = () => {
    fake.posts.length = 0;
    fake.uploads.length = 0;
    fake.renewals.length = 0;
  };
  const issueTokens = () => {
    tokenCount++;
    return Response.json({ token_type: "bearer", expires_in: 7200, access_token: `x-access-${tokenCount}`, refresh_token: `x-refresh-${tokenCount}`, scope: "tweet.read tweet.write users.read offline.access media" });
  };
  const upload = () => {
    const id = String(1_000_000 + fake.uploads.length);
    fake.uploads.push(id);
    return id;
  };
  fake.routes = {
    [`POST ${X_API}/oauth2/token`]: async (request) => {
      const params = new URLSearchParams(await request.text());
      if (!request.headers.get("authorization")?.startsWith("Basic ")) return Response.json({ error: "unauthorized_client" }, { status: 401 });
      if (params.get("grant_type") === "refresh_token") {
        const refreshToken = params.get("refresh_token") ?? "";
        if (refreshToken === "revoked") return Response.json({ error: "invalid_request", error_description: "Value passed for the token was invalid." }, { status: 400 });
        fake.renewals.push(refreshToken);
      } else if (!params.get("code_verifier")) {
        return Response.json({ error: "invalid_request", error_description: "Missing code_verifier" }, { status: 400 });
      }
      return issueTokens();
    },
    [`GET ${X_API}/users/me`]: () => Response.json({ data: { id: X_USER_ID, name: "Rye & Co", username: "ryeandco", profile_image_url: "https://pbs.twimg.com/a.jpg" } }),
    [`POST ${X_API}/media/upload`]: () => Response.json({ data: { id: upload(), media_key: "3_1" } }),
    [`POST ${X_API}/media/upload/initialize`]: () => Response.json({ data: { id: upload(), expires_after_secs: 86400 } }),
    [`POST ${X_API}/media/upload/*/append`]: () => new Response(null, { status: 204 }),
    [`POST ${X_API}/media/upload/*/finalize`]: (request) => {
      const id = new URL(request.url).pathname.split("/").at(-2);
      return Response.json({ data: { id, processing_info: { state: "pending", check_after_secs: 1 } } });
    },
    [`GET ${X_API}/media/upload`]: (request) =>
      Response.json({ data: { id: new URL(request.url).searchParams.get("media_id"), processing_info: { state: "succeeded", progress_percent: 100 } } }),
    [X_CREATE_POST]: async (request) => {
      const body = (await request.json()) as { text?: string; media?: { media_ids: string[] } };
      const post = { id: String(1_800_000_000_000_000_000n + BigInt(fake.posts.length + 1)), text: body.text ?? "", mediaIds: body.media?.media_ids ?? [], createdAt: Date.now() };
      fake.posts.push(post);
      return Response.json({ data: { id: post.id, text: post.text } }, { status: 201 });
    },
    [`GET ${X_API}/users/${X_USER_ID}/tweets`]: (request) => {
      const startTime = Date.parse(new URL(request.url).searchParams.get("start_time") ?? "");
      const recent = fake.posts.filter((p) => p.createdAt >= startTime).reverse();
      // X shortens links to t.co and escapes &, < and >.
      const shown = recent.map((p) => ({ id: p.id, text: `${p.text.replace(/https?:\/\/\S+/g, "https://t.co/abc").replace(/&/g, "&amp;")}${p.mediaIds.length ? " https://t.co/media" : ""}`.trim() }));
      return Response.json(shown.length ? { data: shown, meta: { result_count: shown.length } } : { meta: { result_count: 0 } });
    },
  };
  return fake;
}
