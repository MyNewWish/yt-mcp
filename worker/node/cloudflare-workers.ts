// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** What the server, its bundle and tests load for the "cloudflare:workers" module that workers-oauth-provider imports. */

/** The per-request context workers-oauth-provider expects: it puts the caller's grant in `props`. */
export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: Record<string, unknown>;
}

/** The WorkerEntrypoint base class, which workers-oauth-provider checks handlers against. */
export class WorkerEntrypoint<E = unknown> {
  constructor(
    protected readonly ctx: ExecutionContext,
    protected readonly env: E,
  ) {}
}
