// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Imported first by the server: drops workers-oauth-provider's start-up warning that Client ID Metadata
 * Documents are off, which tells the owner to edit a Cloudflare config yt-mcp doesn't have. They are off
 * on purpose (see mcp/oauth-server.ts); every other warning passes.
 */
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].startsWith("CIMD (Client ID Metadata Document) is disabled")) return;
  warn(...args);
};
