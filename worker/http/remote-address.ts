// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The address a request came from, as its socket saw it: the Node app records it, the Activity reads it.
 * Never a header, which any caller can set.
 */
const remoteAddresses = new WeakMap<Request, string>();

/** Records the socket's address for a request, before the app sees it. */
export function setRemoteAddress(request: Request, address: string | undefined): void {
  if (address) remoteAddresses.set(request, address);
}

/** The socket's address for a request, or null when there was none. */
export function readRemoteAddress(request: Request): string | null {
  return remoteAddresses.get(request) ?? null;
}
