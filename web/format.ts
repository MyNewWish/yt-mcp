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
