// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Both Facebook Providers through the Worker (seam 1): their scopes, and several Pages from one connect, each posted to once.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import { createFakeFacebook } from "../testing/fake-facebook";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

let world: PostingHarness;
const fakeFacebook = createFakeFacebook();

beforeEach(async () => {
  world = await createPostingHarness();
  fakeFacebook.reset();
  for (const [route, handler] of Object.entries(fakeFacebook.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/providers/facebook/app", { values: { appId: "1234567890", appSecret: "fb-secret" } });
});
afterEach(() => vi.unstubAllGlobals());

it("asks Facebook Pages for the three Page scopes only", async () => {
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/facebook/connect", {});

  const scopes = new URL(body.redirectUrl).searchParams.get("scope")?.split(",");

  expect(scopes).toEqual(["pages_show_list", "pages_manage_posts", "pages_read_engagement"]);
});

it("asks Facebook Business Pages for business_management too, so Business-portfolio Pages are listed", async () => {
  await world.call("PUT", "/api/providers/facebook_business/app", { values: { appId: "1234567890", appSecret: "fb-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/facebook_business/connect", {});

  const url = new URL(body.redirectUrl);

  expect(url.searchParams.get("scope")?.split(",")).toEqual(["pages_show_list", "pages_manage_posts", "pages_read_engagement", "business_management"]);
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/oauth\/facebook_business\/callback$/);
});

it("connects every Page at once and posts a link to each of them", async () => {
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/facebook/connect", {});
  const callback = await world.call("GET", `/oauth/facebook/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  const pages = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body;

  const { body: created } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Saturday market",
    accountIds: pages.map((p) => p.id),
    optionsByProvider: { facebook: { link: "https://ryeandco.example/saturday" } },
    schedule: { kind: "now" },
  });
  await world.env.DELIVERY.runAlarms();
  const detail = await world.readPost(created.post.id);

  const connected = new URL(callback.headers.get("location") ?? "", "https://f.example").searchParams.get("connected");

  expect(connected?.split(", ").sort()).toEqual(["Rye & Co Bakery", "Rye & Co Café"]);
  expect(pages.map((p) => [p.label, p.reconnectInDays]).sort()).toEqual([
    ["Rye & Co Bakery", null],
    ["Rye & Co Café", null],
  ]);
  expect(detail.deliveries.map((d) => d.status)).toEqual(["published", "published"]);
  expect(fakeFacebook.posts.map((p) => p.form.link)).toEqual(["https://ryeandco.example/saturday", "https://ryeandco.example/saturday"]);
});

it("connects through Facebook Business Pages only the Pages a Business portfolio owns, so no Page is posted to twice", async () => {
  await world.call("PUT", "/api/providers/facebook_business/app", { values: { appId: "1234567890", appSecret: "fb-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/facebook_business/connect", {});
  await world.call("GET", `/oauth/facebook_business/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);

  const pages = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body;

  expect(pages.map((p) => [p.providerId, p.label])).toEqual([["facebook_business", "Rye & Co Bakery"]]);
});
