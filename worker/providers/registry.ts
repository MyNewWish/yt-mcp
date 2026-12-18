// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The only place that lists Providers. Adding a network is one module plus one line here. */
import type { ProviderId } from "../../shared/domain";
import type { AnyProvider } from "../provider";
import { blueskyProvider } from "./bluesky/bluesky";
import { facebookProvider } from "./facebook/facebook";
import { facebookBusinessProvider } from "./facebook/facebook-business";
import { instagramProvider } from "./instagram/instagram";
import { linkedinProvider } from "./linkedin/linkedin";
import { linkedinPagesProvider } from "./linkedin/linkedin-pages";
import { threadsProvider } from "./threads/threads";
import { tiktokProvider } from "./tiktok/tiktok";
import { xProvider } from "./x/x";
import { youtubeProvider } from "./youtube/youtube";

/** Every Provider, in the order the dashboard shows them. */
export const PROVIDERS: readonly AnyProvider[] = [blueskyProvider as unknown as AnyProvider, xProvider as unknown as AnyProvider, linkedinProvider as unknown as AnyProvider, linkedinPagesProvider as unknown as AnyProvider, threadsProvider as unknown as AnyProvider, instagramProvider as unknown as AnyProvider, facebookProvider as unknown as AnyProvider, facebookBusinessProvider as unknown as AnyProvider, tiktokProvider as unknown as AnyProvider, youtubeProvider as unknown as AnyProvider];

/** The Provider with this id, or null. */
export function findProvider(id: ProviderId): AnyProvider | null {
  return PROVIDERS.find((provider) => provider.id === id) ?? null;
}
