// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The only place that lists Providers. */
import type { ProviderId } from "../../shared/domain";
import type { AnyProvider } from "../provider";
import { youtubeProvider } from "./youtube/youtube";

/** Every Provider, in the order the dashboard shows them. */
export const PROVIDERS: readonly AnyProvider[] = [youtubeProvider as unknown as AnyProvider];

/** The Provider with this id, or null. */
export function findProvider(id: ProviderId): AnyProvider | null {
  return PROVIDERS.find((provider) => provider.id === id) ?? null;
}
