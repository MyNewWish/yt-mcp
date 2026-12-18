// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Notifier for Cloudflare Email Service: the optional `send_email` binding named EMAIL, sending
 * from EMAIL_FROM. Without either, it is off and nothing is sent or reported as an error.
 * https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
 */
import type { Notification } from "../../shared/domain";
import { readEmailStatus } from "../api/bootstrap";
import type { Env } from "../env";
import type { NotificationBatch, Notifier } from "../notifier";

const TITLES: Record<Notification["kind"], string> = {
  delivery_failed: "A post failed",
  account_needs_reconnect: "An account needs reconnecting",
  login_expiring: "A login is expiring",
  key_mismatch: "ENCRYPTION_KEY no longer matches",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Where an item's "Open" link goes. */
function findLink(item: Notification, instanceUrl: string): string {
  if (item.postId) return `${instanceUrl}/posts/${item.postId}`;
  return `${instanceUrl}/accounts`;
}

/** The subject: the one Notification's title, or how many there are. */
export function buildSubject(items: Notification[]): string {
  return items.length === 1 ? `Fanout: ${TITLES[items[0]!.kind]}` : `Fanout: ${items.length} Notifications`;
}

/** The plain-text and HTML bodies: each Notification's message, its post's text, the suggested fix and a link. */
export function buildBodies(batch: NotificationBatch): { text: string; html: string } {
  const sections = batch.items.map((item) => {
    const postText = item.postId ? batch.postTextById[item.postId] : undefined;
    return { item, postText: postText ? (postText.length > 280 ? `${postText.slice(0, 280)}…` : postText) : null, link: findLink(item, batch.instanceUrl) };
  });
  const text = [
    ...sections.map(({ item, postText, link }) =>
      [`${TITLES[item.kind]}: ${item.message}`, postText ? `Post: "${postText}"` : null, item.suggestion ? `What to do: ${item.suggestion}` : null, `Open: ${link}`].filter(Boolean).join("\n"),
    ),
    `Turn these emails off by removing EMAIL_FROM from the Worker's settings. ${batch.instanceUrl}/settings`,
  ].join("\n\n");
  const html = [
    ...sections.map(
      ({ item, postText, link }) =>
        `<h2 style="font-size:16px;margin:24px 0 4px">${escapeHtml(TITLES[item.kind])}</h2>` +
        `<p style="margin:0 0 6px">${escapeHtml(item.message)}</p>` +
        (postText ? `<blockquote style="margin:0 0 6px;padding-left:10px;border-left:3px solid #ccc;color:#555">${escapeHtml(postText)}</blockquote>` : "") +
        (item.suggestion ? `<p style="margin:0 0 6px"><b>What to do:</b> ${escapeHtml(item.suggestion)}</p>` : "") +
        `<p style="margin:0"><a href="${escapeHtml(link)}">Open in Fanout</a></p>`,
    ),
    `<p style="margin-top:28px;color:#777;font-size:12px">Sent by your Fanout at <a href="${escapeHtml(batch.instanceUrl)}">${escapeHtml(batch.instanceUrl)}</a>. Notification emails are set up in <a href="${escapeHtml(batch.instanceUrl)}/settings">Settings</a>.</p>`,
  ].join("\n");
  return { text, html: `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">${html}</div>` };
}

/** Sends through Email Service when configured; off otherwise. */
export function createEmailNotifier(env: Env): Notifier {
  const status = readEmailStatus(env);
  return {
    isEnabled: status.isConfigured && status.recipients.length > 0,
    async send(batch) {
      if (!env.EMAIL || !status.from) throw new Error("Email isn't configured.");
      await env.EMAIL.send({ from: status.from, to: batch.to, subject: buildSubject(batch.items), ...buildBodies(batch) });
    },
  };
}

/** What an Email Service error means, in plain words with the fix. */
export function explainEmailError(error: unknown): string {
  const code = (error as { code?: string } | null)?.code ?? "";
  if (code === "E_RECIPIENT_NOT_ALLOWED" || code === "E_RECIPIENT_PLAN_RESTRICTED") return "Cloudflare refused a recipient: on the Free plan, verify each address in Email Service first.";
  if (code.startsWith("E_SENDER")) return "Cloudflare refused the sender: EMAIL_FROM must be on a domain onboarded to Email Service.";
  if (code === "E_DAILY_LIMIT_EXCEEDED" || code === "E_RATE_LIMIT_EXCEEDED") return "Cloudflare's sending limit is reached for now; try again later.";
  return `Cloudflare couldn't send it: ${error instanceof Error ? error.message : String(error)}`;
}
