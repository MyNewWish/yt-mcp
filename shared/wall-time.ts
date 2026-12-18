// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Wall-clock times in IANA time zones, through Intl only, for the browser and the Worker alike. */

/** The wall-clock parts of a time in a time zone. */
function readWallParts(at: number, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  return Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
}

/** How far a time zone is ahead of UTC at a moment, in milliseconds. */
function readZoneOffsetMs(at: number, timeZone: string): number {
  const p = readWallParts(at, timeZone);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(at / 1000) * 1000;
}

/** A time as a datetime-local value ("2026-12-19T08:00") in a time zone. */
export function toWallTime(at: number, timeZone: string): string {
  const p = readWallParts(at, timeZone);
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** The moment a datetime-local value means in a time zone; null when the value is incomplete. */
export function fromWallTime(value: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const asUtc = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  // Correct twice: the offset can differ on either side of a daylight-saving change.
  const firstGuessAt = asUtc - readZoneOffsetMs(asUtc, timeZone);
  return asUtc - readZoneOffsetMs(firstGuessAt, timeZone);
}

/** "UTC+1", "UTC−5", "UTC+5:30": a time zone's offset now. */
export function formatZoneOffset(timeZone: string, nowAt = Date.now()): string {
  const minutes = Math.round(readZoneOffsetMs(nowAt, timeZone) / 60_000);
  const sign = minutes < 0 ? "−" : "+";
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
}

/** The first moment of the day that `at` falls on, in a time zone. */
export function findStartOfDay(at: number, timeZone: string): number {
  const p = readWallParts(at, timeZone);
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, "0");
  return fromWallTime(`${p.year}-${pad(p.month)}-${pad(p.day)}T00:00`, timeZone)!;
}
