// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The short letter mark the design uses for each Connector. */
const MARKS: Record<string, string> = { youtube: "Yt" };

/** A Connector's letter mark in a soft square. */
export function ConnectorMark({ connectorId, name, size = 40 }: { connectorId: string; name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      className="bg-soft text-accent flex flex-none items-center justify-center rounded-[10px] font-bold"
    >
      {MARKS[connectorId] ?? name.slice(0, 2)}
    </span>
  );
}
