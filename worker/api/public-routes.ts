// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** API routes anyone may call: the setup state, the session, and sign-out. */
import { Hono } from "hono";
import type { Session } from "../../shared/api";
import { buildActor, recordActivity } from "../activity/activity-log";
import { readSetupState } from "../auth/allowlist";
import { endSession, readSessionEmail } from "../auth/sessions";
import type { AppEnv } from "../http/app-env";

/** The public /api routes. */
export const publicRoutes = new Hono<AppEnv>();

publicRoutes.get("/setup", async (c) => c.json(await readSetupState(c.env, new URL(c.req.url).origin)));

publicRoutes.get("/session", async (c) => {
  const email = await readSessionEmail(c);
  const session: Session = { isSignedIn: email !== null, email };
  return c.json(session);
});

publicRoutes.post("/session/sign-out", async (c) => {
  // Read first: only a live session's ending is an Activity entry.
  const email = await readSessionEmail(c);
  await endSession(c);
  if (email) await recordActivity(c.env.DB, buildActor(c.req.raw, email), { action: "sign_out" });
  return c.body(null, 204);
});
