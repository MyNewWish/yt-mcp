// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * npm run smoke -- https://fanout.<you>.workers.dev
 *
 * Optional, for the signed-in checks (read from the environment, never from arguments, so they stay
 * out of shell history):
 *   FANOUT_SESSION        the dashboard's session cookie, "name=value", copied from the browser
 *   BLUESKY_HANDLE        a Bluesky test account; one post is published to it
 *   BLUESKY_APP_PASSWORD  an app password for that account
 */
import { runSmoke } from "./smoke-lib.mjs";

const baseUrl = process.argv[2];
if (!baseUrl) {
  console.error("Usage: npm run smoke -- <your Fanout URL>");
  process.exit(2);
}
const { FANOUT_SESSION, BLUESKY_HANDLE, BLUESKY_APP_PASSWORD } = process.env;
try {
  await runSmoke({
    baseUrl,
    fetch,
    session: FANOUT_SESSION || undefined,
    bluesky: BLUESKY_HANDLE && BLUESKY_APP_PASSWORD ? { identifier: BLUESKY_HANDLE, appPassword: BLUESKY_APP_PASSWORD } : undefined,
    log: (line) => console.log(line),
  });
  console.log("Smoke test passed.");
} catch (error) {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
