// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * One object per Account; it serialises token renewals. Networks that rotate refresh tokens (X,
 * TikTok) invalidate the old one on use, so two renewals at once would leave one holding a dead token.
 */
import { DurableObject } from "cloudflare:workers";
import type { AccountId } from "../../shared/domain";
import { renewAccountLogin, type RenewalOutcome } from "../accounts/token-refresh";
import type { Env } from "../env";

/** The Durable Object behind one Account. */
export class AccountObject extends DurableObject<Env> {
  private renewal: Promise<RenewalOutcome> | null = null;

  /** Renews the login if it is due (or always, when forced). Callers arriving meanwhile share the one renewal. */
  async renew(accountId: AccountId, isForced: boolean): Promise<RenewalOutcome> {
    this.renewal ??= renewAccountLogin(this.env, accountId, isForced).finally(() => {
      this.renewal = null;
    });
    return this.renewal;
  }
}
