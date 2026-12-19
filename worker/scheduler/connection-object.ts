// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * One object per Connection; it serialises token renewals. A network that rotates refresh tokens
 * invalidates the old one on use, so two renewals at once would leave one holding a dead token.
 */
import { DurableObject } from "cloudflare:workers";
import type { ConnectionId } from "../../shared/domain";
import { renewConnectionLogin, type RenewalOutcome } from "../channels/token-refresh";
import type { Env } from "../env";
import { ensureEncryptionKey } from "../config/encryption-key";

/** The Durable Object behind one Connection. */
export class ConnectionObject extends DurableObject<Env> {
  private renewal: Promise<RenewalOutcome> | null = null;

  /** Renews the login if it is due (or always, when forced). Callers arriving meanwhile share the one renewal. */
  async renew(connectionId: ConnectionId, isForced: boolean): Promise<RenewalOutcome> {
    this.renewal ??= ensureEncryptionKey(this.env)
      .then(() => renewConnectionLogin(this.env, connectionId, isForced))
      .finally(() => {
        this.renewal = null;
      });
    return this.renewal;
  }
}
