// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/settings: instance-wide settings, and how people get in (sign-in or not, the allowed emails and the GitHub app). */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import { parseAccessMode, parseSignInSetup, saveSignInSetup, SetupFieldError } from "../auth/setup-routes";
import { listSignInProviders, readAccessMode, readAllowedEmails, writeAccessMode } from "../auth/setup-store";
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
  let access;
  try {
    // The Google client is the YouTube Connector App, changed on its own page.
    signIn = parseSignInSetup({ allowedEmails: body.allowedEmails, github: body.github });
    access = parseAccessMode(body.access);
  } catch (error) {
    if (error instanceof SetupFieldError) return createErrorResponse("validation", error.message, error.field);
    throw error;
  }
  const email = c.get("email");
  if (email && signIn.allowedEmails && !signIn.allowedEmails.includes(email)) {
    return createErrorResponse("conflict", `Keep your own email (${email}) in the list, or you'd sign yourself out. Another allowed email can remove it.`, "allowedEmails");
  }
  // Turning sign-in on with nobody able to sign in would lock everyone out.
  if (access === "sign_in" && (await readAccessMode(c.env.DB)) !== "sign_in") {
    if ((signIn.allowedEmails ?? (await readAllowedEmails(c.env.DB))).length === 0) {
      return createErrorResponse("validation", "List at least one email allowed to sign in before turning sign-in on.", "allowedEmails");
    }
    if ((await listSignInProviders(c.env)).length === 0) return createErrorResponse("validation", "Save the Google client first: sign-in uses it.", "access");
  }
  // Only the names of the changed settings, never their values.
  const changed = [
    ...(access ? ["accessMode"] : []),
    ...(typeof body.timezone === "string" ? ["timezone"] : []),
    ...(signIn.allowedEmails ? ["allowedEmails"] : []),
    ...(signIn.github !== undefined ? ["githubApp"] : []),
  ];
  if (typeof body.timezone === "string") await writeSetting(c.env.DB, "timezone", body.timezone);
  if (signIn.allowedEmails || signIn.github !== undefined) await saveSignInSetup(c, signIn);
  if (access) await writeAccessMode(c.env.DB, access).run();
  if (changed.length > 0) await recordActivity(c.env.DB, c.get("actor"), { action: "settings_update", target: { kind: "settings" }, detail: { settings: changed } });
  return c.json(await readSettings(c.env));
});
