// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * yt-mcp has no sign-in, so it only answers requests addressed to this machine. A web page can't reach
 * it through DNS rebinding either: such a request carries the attacker's host name, which isn't here.
 */

/** Host names yt-mcp answers to, without the port. host.docker.internal is how a container reaches it. */
export const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"] as const;

/** Whether the request was addressed to this machine. */
export function isLocalRequest(request: Request): boolean {
  return (LOCAL_HOSTNAMES as readonly string[]).includes(new URL(request.url).hostname);
}
