// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Dates and times in the user's time zone, the way the design writes them. */

function readDayKey(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** "09:14" */
export function formatTime(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
}

/** "Today, 09:14", "Yesterday, 18:02", or "Sat 19 Dec, 08:00". */
export function formatWhen(at: number, timeZone: string, nowAt = Date.now()): string {
  const day = readDayKey(at, timeZone);
  if (day === readDayKey(nowAt, timeZone)) return `Today, ${formatTime(at, timeZone)}`;
  if (day === readDayKey(nowAt - 86_400_000, timeZone)) return `Yesterday, ${formatTime(at, timeZone)}`;
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(at).replace(",", "");
  return `${date}, ${formatTime(at, timeZone)}`;
}

/** The first line of a post, cut to `maxLength` with an ellipsis. */
export function summarizeText(text: string, maxLength = 44): string {
  const firstLine = text.split("\n")[0] ?? "";
  return firstLine.length > maxLength ? `${firstLine.slice(0, maxLength).trimEnd()}…` : firstLine;
}

/** "2 Dec" */
export function formatDay(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(at);
}

/** "just now", "5 minutes ago", "2 hours ago", "9 days ago". */
export function formatAgo(at: number, nowAt = Date.now()): string {
  const minutes = Math.floor((nowAt - at) / 60_000);
  const say = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return say(minutes, "minute");
  if (minutes < 48 * 60) return say(Math.floor(minutes / 60), "hour");
  return say(Math.floor(minutes / (24 * 60)), "day");
}
