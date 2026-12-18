// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The readable prefix of each kind of id. */
export const ID_PREFIXES = ["ch", "con", "post", "del", "med", "ntf", "evt"] as const;
/** The readable prefix of an id. */
export type IdPrefix = (typeof ID_PREFIXES)[number];

/** A new random id with a readable prefix, e.g. `ch_3f9c…`. */
export function createId<T extends string>(prefix: IdPrefix): T {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}` as T;
}
