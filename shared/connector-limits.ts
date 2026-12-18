// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** A Connector's limits in plain words, shared by the setup wizard and the generated docs so they agree. */
import type { ContentLimits, RateLimit } from "./connector-data";

/** "a day", "an hour", "every 15 minutes"… */
export function describeWindow(windowMs: number): string {
  if (windowMs === 86_400_000) return "a day";
  if (windowMs === 3_600_000) return "an hour";
  if (windowMs === 60_000) return "a minute";
  if (windowMs % 86_400_000 === 0) return `every ${windowMs / 86_400_000} days`;
  if (windowMs % 3_600_000 === 0) return `every ${windowMs / 3_600_000} hours`;
  return `every ${Math.round(windowMs / 60_000)} minutes`;
}

/** Bytes as MB to one decimal place at most: "15.7 MB", "8 MB". */
function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 100_000) / 10} MB`;
}

const ACTION_UNITS: Record<RateLimit["action"], string> = { post: "posts", upload: "uploads", quota_unit: "API quota units" };

/** One line per limit, ending with how yt-mcp keeps to them. */
export function describeLimits(content: ContentLimits, rateLimits: RateLimit[]): string[] {
  return [
    `Up to ${content.maxChars.toLocaleString("en-US")} characters a post.`,
    ...(content.images.maxCount > 0
      ? [`${content.images.maxCount === 1 ? "One image" : `Up to ${content.images.maxCount} images`}${content.images.maxBytes ? `, ${formatMegabytes(content.images.maxBytes)} each` : ""}.`]
      : []),
    ...(content.videos.maxCount > 0 ? [`One video${content.videos.maxDurationMs ? `, up to ${Math.round(content.videos.maxDurationMs / 60_000)} minutes` : ""}.`] : []),
    ...rateLimits.map(
      (limit) =>
        `${limit.limit.toLocaleString("en-US")} ${ACTION_UNITS[limit.action]} ${describeWindow(limit.windowMs)}${limit.scope === "channel" ? " per channel" : " for your app"}.`,
    ),
    "A post that would go over fails before it starts and says when the limit resets.",
  ];
}
