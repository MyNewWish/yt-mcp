// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/settings: instance-wide settings. Secrets are never settings: they live in Cloudflare. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { writeSetting } from "../settings";
import { explainEmailError } from "../notifications/email-notifier";
import { readEmailStatus, readSettings } from "./bootstrap";

/** Whether the runtime knows this IANA time zone. */
function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The /api/settings routes; signed in. */
export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get("/", async (c) => c.json(await readSettings(c.env)));

/** Sends a test email to the recipients, saying in plain words what Cloudflare refused. */
settingsRoutes.post("/test-email", async (c) => {
  const status = readEmailStatus(c.env);
  if (!c.env.EMAIL || !status.from) return createErrorResponse("conflict", "Email is off: add the EMAIL binding and EMAIL_FROM first.");
  if (status.recipients.length === 0) return createErrorResponse("conflict", "There's no one to email: set NOTIFY_EMAILS or ALLOWED_EMAILS.");
  const origin = new URL(c.req.url).origin;
  try {
    await c.env.EMAIL.send({
      from: status.from,
      to: status.recipients,
      subject: "Fanout: test email",
      text: `Notification emails from your Fanout at ${origin} work. You'll get one when a post fails, an account needs reconnecting, or a login is about to expire.`,
    });
  } catch (error) {
    return createErrorResponse("conflict", explainEmailError(error));
  }
  return c.json({ sentTo: status.recipients });
});

settingsRoutes.patch("/", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (!body) return createErrorResponse("validation", "Send the settings as a JSON object.");
  if (body.timezone !== undefined) {
    if (typeof body.timezone !== "string" || !isTimeZone(body.timezone)) {
      return createErrorResponse("validation", "Pick a time zone from the list, such as Europe/Lisbon.", "timezone");
    }
    await writeSetting(c.env.DB, "timezone", body.timezone);
    // Only the names of the changed settings, never their values.
    await recordActivity(c.env.DB, c.get("actor"), { action: "settings_update", target: { kind: "settings" }, detail: { settings: ["timezone"] } });
  }
  return c.json(await readSettings(c.env));
});
