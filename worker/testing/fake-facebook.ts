// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** A fake Facebook: the login, two managed Pages (one in a Business portfolio), photos (published or not), feed posts and videos. */
import { GRAPH_VERSION } from "../providers/meta/graph";
import type { Routes } from "./provider-contract";

export const FACEBOOK_API = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const FACEBOOK_FEED = `POST ${FACEBOOK_API}/*/feed`;
export const FACEBOOK_PHOTOS = `POST ${FACEBOOK_API}/*/photos`;
export const FACEBOOK_VIDEOS = `POST https://graph-video.facebook.com/${GRAPH_VERSION}/*/videos`;
export const BAKERY_PAGE_ID = "104000000000001";

/** The fake: its routes and what was posted. */
export interface FakeFacebook {
  routes: Routes;
  posts: { id: string; kind: "feed" | "photo" | "video"; form: Record<string, string> }[];
  unpublishedPhotoIds: string[];
  reset(): void;
}

export function createFakeFacebook(): FakeFacebook {
  let nextId = 1;
  const fake: FakeFacebook = {
    routes: {},
    posts: [],
    unpublishedPhotoIds: [],
    reset: () => {
      fake.posts.length = 0;
      fake.unpublishedPhotoIds.length = 0;
    },
  };
  const readForm = async (request: Request) => Object.fromEntries(new URLSearchParams(await request.text()));
  const pageOf = (request: Request) => new URL(request.url).pathname.split("/").at(-2)!;
  fake.routes = {
    [`GET ${FACEBOOK_API}/oauth/access_token`]: (request) => {
      const params = new URL(request.url).searchParams;
      if (!params.get("client_secret")) return Response.json({ error: { message: "Missing client_secret", code: 101 } }, { status: 400 });
      return Response.json({ access_token: params.get("grant_type") === "fb_exchange_token" ? "fb-user-long" : "fb-user-short", token_type: "bearer" });
    },
    // The Bakery belongs to a Business portfolio; the Café is owned by a person. Like Graph, `business` comes only when asked for.
    [`GET ${FACEBOOK_API}/me/accounts`]: (request) => {
      const hasBusiness = new URL(request.url).searchParams.get("fields")?.split(",").includes("business") ?? false;
      return Response.json({
        data: [
          { id: BAKERY_PAGE_ID, name: "Rye & Co Bakery", access_token: "fb-page-bakery", picture: { data: { url: "https://scontent.xx.fbcdn.net/b.jpg" } }, ...(hasBusiness ? { business: { id: "205000000000001", name: "Rye & Co Ltd" } } : {}) },
          { id: "104000000000002", name: "Rye & Co Café", access_token: "fb-page-cafe" },
        ],
      });
    },
    [FACEBOOK_FEED]: async (request) => {
      const id = `${pageOf(request)}_${nextId++}`;
      fake.posts.push({ id, kind: "feed", form: await readForm(request) });
      return Response.json({ id });
    },
    [FACEBOOK_PHOTOS]: async (request) => {
      const form = await readForm(request);
      const id = String(2000 + nextId++);
      if (form.published === "false") {
        fake.unpublishedPhotoIds.push(id);
        return Response.json({ id });
      }
      const postId = `${pageOf(request)}_${nextId++}`;
      fake.posts.push({ id: postId, kind: "photo", form });
      return Response.json({ id, post_id: postId });
    },
    [FACEBOOK_VIDEOS]: async (request) => {
      const id = String(3000 + nextId++);
      fake.posts.push({ id, kind: "video", form: await readForm(request) });
      return Response.json({ id });
    },
    [`GET ${FACEBOOK_API}/*`]: (request) => {
      const id = new URL(request.url).pathname.split("/").at(-1);
      return Response.json({ id, permalink_url: `https://www.facebook.com/ryeandco/posts/${id?.split("_").at(-1)}` });
    },
  };
  return fake;
}
