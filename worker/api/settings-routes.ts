// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/settings: instance-wide settings, and who may sign in (the allowed emails and the GitHub app). */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import { parseSignInSetup, saveSignInSetup, SetupFieldError } from "../auth/setup-routes";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { writeSetting } from "../settings";
import { readSettings } from "./bootstrap";

/** Whether the runtime knows this IANA time zone. */
function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The /api/settings routes */
export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get("/", async (c) => c.json(await readSettings(c.env)));

settingsRoutes.patch("/", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (!body) return createErrorResponse("validation", "Send the settings as a JSON object.");
  if (body.timezone !== undefined && (typeof body.timezone !== "string" || !isTimeZone(body.timezone))) {
    return createErrorResponse("validation", "Pick a time zone from the list, such as Europe/Lisbon.", "timezone");
  }
  let signIn;
  try {
    // The Google client is the YouTube Connector App, changed on its own page.
    signIn = parseSignInSetup({ allowedEmails: body.allowedEmails, github: body.github });
  } catch (error) {
    if (error instanceof SetupFieldError) return createErrorResponse("validation", error.message, error.field);
    throw error;
  }
  if (signIn.allowedEmails && !signIn.allowedEmails.includes(c.get("email"))) {
    return createErrorResponse("conflict", `Keep your own email (${c.get("email")}) in the list, or you'd sign yourself out. Another allowed email can remove it.`, "allowedEmails");
  }
  // Only the names of the changed settings, never their values.
  const changed = [
    ...(typeof body.timezone === "string" ? ["timezone"] : []),
    ...(signIn.allowedEmails ? ["allowedEmails"] : []),
    ...(signIn.github !== undefined ? ["githubApp"] : []),
  ];
  if (typeof body.timezone === "string") await writeSetting(c.env.DB, "timezone", body.timezone);
  if (signIn.allowedEmails || signIn.github !== undefined) await saveSignInSetup(c, signIn);
  if (changed.length > 0) await recordActivity(c.env.DB, c.get("actor"), { action: "settings_update", target: { kind: "settings" }, detail: { settings: changed } });
  return c.json(await readSettings(c.env));
});
