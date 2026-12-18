// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** A fake Threads: its login endpoints on top of the fake container API. */
import { createFakeContainerApi, type FakeContainerApi } from "./fake-meta";

export const THREADS_HOST = "https://graph.threads.net";
export const THREADS_API = `${THREADS_HOST}/v1.0`;
export const THREADS_PUBLISH = `POST ${THREADS_API}/*/threads_publish`;
export const THREADS_USER_ID = "26113456789012345";

export function createFakeThreads(): FakeContainerApi {
  const fake = createFakeContainerApi({
    api: THREADS_API,
    createPath: "threads",
    publishPath: "threads_publish",
    limitPath: "threads_publishing_limit",
    statusField: "status",
    permalinkBase: "https://www.threads.net/@ryeandco/post",
    quotaTotal: 250,
  });
  Object.assign(fake.routes, {
    [`POST ${THREADS_HOST}/oauth/access_token`]: async (request: Request) => {
      const form = new URLSearchParams(await request.text());
      if (!form.get("client_secret")) return Response.json({ error: { message: "Missing client secret", code: 101 } }, { status: 400 });
      return Response.json({ access_token: "th-short", user_id: THREADS_USER_ID });
    },
    [`GET ${THREADS_HOST}/access_token`]: () => Response.json({ access_token: "th-long", token_type: "bearer", expires_in: 5_183_944 }),
    [`GET ${THREADS_HOST}/refresh_access_token`]: () => Response.json({ access_token: "th-renewed", token_type: "bearer", expires_in: 5_183_944 }),
    [`GET ${THREADS_API}/me`]: () => Response.json({ id: THREADS_USER_ID, username: "ryeandco", name: "Rye & Co", threads_profile_picture_url: "https://scontent.cdninstagram.com/a.jpg" }),
  });
  return fake;
}
