// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Helpers for scripts/setup.mjs and scripts/generate-key.mjs, kept apart so they can be tested.
import { randomBytes } from "node:crypto";

/**
 * How to start `npm` or `npx`. On Windows they are .cmd shims, which Node starts only through a shell.
 * The arguments are fixed words from the setup script, never user input, so joining them is safe.
 * @param {string} bin
 * @param {string[]} args
 * @param {string} [platform]
 * @returns {{ file: string; args: string[]; shell: boolean }}
 */
export function buildCommand(bin, args, platform = process.platform) {
  if (platform === "win32") return { file: [bin, ...args].join(" "), args: [], shell: true };
  return { file: bin, args, shell: false };
}

/**
 * Secret names from `wrangler secret list --format json`, or null when the output can't be read.
 * @param {string} stdout
 * @returns {Set<string> | null}
 */
export function parseSecretNames(stdout) {
  const start = stdout.indexOf("[");
  const end = stdout.lastIndexOf("]");
  if (start < 0 || end < start) return null;
  try {
    const list = JSON.parse(stdout.slice(start, end + 1));
    if (!Array.isArray(list)) return null;
    return new Set(list.map((s) => (s && typeof s.name === "string" ? s.name : "")).filter(Boolean));
  } catch {
    return null;
  }
}

/**
 * The typed allowlist as ALLOWED_EMAILS stores it: trimmed, lower case, comma-separated.
 * @param {string} text
 * @returns {{ ok: true; value: string } | { ok: false; invalid: string }}
 */
export function parseEmailList(text) {
  const emails = text
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const invalid = emails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (invalid !== undefined) return { ok: false, invalid };
  return { ok: true, value: emails.join(",") };
}

/**
 * Which secrets to write. ENCRYPTION_KEY is written only when the Worker has none: replacing it makes
 * every stored token and Provider App secret unreadable. ALLOWED_EMAILS is written when emails were typed, kept
 * when none were typed on a re-run, and required on a first setup.
 * @param {{ existingSecretNames: Set<string> | null; typedEmails: string }} input
 * @returns {{ ok: false; reason: "secrets_unreadable" | "emails_needed" } | { ok: true; allowedEmails: "typed" | "keep"; encryptionKey: "generate" | "keep" }}
 */
export function planSecrets({ existingSecretNames, typedEmails }) {
  if (!existingSecretNames) return { ok: false, reason: "secrets_unreadable" };
  if (!typedEmails && !existingSecretNames.has("ALLOWED_EMAILS")) return { ok: false, reason: "emails_needed" };
  return {
    ok: true,
    allowedEmails: typedEmails ? "typed" : "keep",
    encryptionKey: existingSecretNames.has("ENCRYPTION_KEY") ? "keep" : "generate",
  };
}

/**
 * A new ENCRYPTION_KEY: 32 random bytes as base64 (44 characters), made with Node's crypto so it works on any OS.
 * @returns {string}
 */
export function generateKey() {
  return randomBytes(32).toString("base64");
}
