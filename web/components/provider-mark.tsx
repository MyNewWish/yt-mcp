// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The short letter mark the design uses for each Provider. */
const MARKS: Record<string, string> = { bluesky: "Bs", x: "X", linkedin: "in", threads: "Th", instagram: "Ig", facebook: "f", tiktok: "Tt", youtube: "Yt" };

/** A Provider's letter mark in a soft square. */
export function ProviderMark({ providerId, name, size = 40 }: { providerId: string; name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      className="bg-soft text-accent flex flex-none items-center justify-center rounded-[10px] font-bold"
    >
      {MARKS[providerId] ?? name.slice(0, 2)}
    </span>
  );
}
