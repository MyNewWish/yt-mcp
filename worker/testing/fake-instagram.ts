// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** A fake Instagram: its login endpoints on top of the fake container API. */
import { GRAPH_VERSION } from "../providers/meta/graph";
import { createFakeContainerApi, type FakeContainerApi } from "./fake-meta";

export const INSTAGRAM_HOST = "https://graph.instagram.com";
export const INSTAGRAM_API = `${INSTAGRAM_HOST}/${GRAPH_VERSION}`;
export const INSTAGRAM_PUBLISH = `POST ${INSTAGRAM_API}/*/media_publish`;
export const INSTAGRAM_USER_ID = "17841400000000001";

export function createFakeInstagram(): FakeContainerApi {
  const fake = createFakeContainerApi({
    api: INSTAGRAM_API,
    createPath: "media",
    publishPath: "media_publish",
    limitPath: "content_publishing_limit",
    statusField: "status_code",
    permalinkBase: "https://www.instagram.com/p",
    quotaTotal: 100,
  });
  Object.assign(fake.routes, {
    "POST https://api.instagram.com/oauth/access_token": async (request: Request) => {
      const form = new URLSearchParams(await request.text());
      if (!form.get("client_secret")) return Response.json({ error_type: "OAuthException", code: 400, error_message: "Missing client_secret" }, { status: 400 });
      return Response.json({ data: [{ access_token: "ig-short", user_id: INSTAGRAM_USER_ID, permissions: "instagram_business_basic,instagram_business_content_publish" }] });
    },
    [`GET ${INSTAGRAM_HOST}/access_token`]: () => Response.json({ access_token: "ig-long", token_type: "bearer", expires_in: 5_183_944 }),
    [`GET ${INSTAGRAM_HOST}/refresh_access_token`]: () => Response.json({ access_token: "ig-renewed", token_type: "bearer", expires_in: 5_183_944 }),
    [`GET ${INSTAGRAM_API}/me`]: () => Response.json({ user_id: INSTAGRAM_USER_ID, id: "26000000000000001", username: "ryeandco", name: "Rye & Co" }),
  });
  return fake;
}
