// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** What the Node server and tests load for the "cloudflare:workers" module (see module-hooks.ts and vitest.config.ts): its base classes. */
export class DurableObject<E = unknown> {
  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: E,
  ) {}
}

/** The WorkerEntrypoint base class, which workers-oauth-provider checks handlers against. */
export class WorkerEntrypoint<E = unknown> {
  constructor(
    protected readonly ctx: ExecutionContext,
    protected readonly env: E,
  ) {}
}
