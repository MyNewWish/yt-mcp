// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Connected Accounts, grouped by Connector (design: Accounts). */
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { AccountSummary } from "../../shared/api";
import { ApiRequestError, callApi } from "../api";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Notice, PageTitle, Pill } from "../components/ui";
import { useBootstrap } from "../session";

/** Days ahead at which a coming reconnect gets a notice. */
const RECONNECT_WARNING_DAYS = 7;

/** Every connected Account. */
export function AccountsPage() {
  const { bootstrap } = useBootstrap();
  const { accounts, connectors } = bootstrap;
  const groups = connectors.map((p) => ({ connector: p, accounts: accounts.filter((a) => a.connectorId === p.id) })).filter((g) => g.accounts.length > 0);
  const expiring = accounts.filter((a) => a.status === "active" && a.reconnectInDays !== null && a.reconnectInDays <= RECONNECT_WARNING_DAYS);
  const nameOf = (connectorId: string) => connectors.find((p) => p.id === connectorId)?.name ?? connectorId;

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
      <PageTitle
        title="Accounts"
        lead={
          accounts.length === 0
            ? "No accounts yet. Set up a connector, then connect as many accounts as you like."
            : `${accounts.length} account${accounts.length === 1 ? "" : "s"} on ${groups.length} connector${groups.length === 1 ? "" : "s"}. Labels are yours, to tell similar accounts apart.`
        }
        action={
          <Link to="/connectors" className={`${buttonClass("primary")} px-4.5`}>
            Connect an account
          </Link>
        }
      />
      {expiring.map((account) => (
        <div key={account.id} role="status" className="bg-warn-bg text-warn flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm leading-normal">
          <span className="flex-[1_1_320px]">
            <b>
              {nameOf(account.connectorId)} · {account.label}
            </b>{" "}
            stops working in {account.reconnectInDays} day{account.reconnectInDays === 1 ? "" : "s"}. {nameOf(account.connectorId)} logins can't renew
            themselves, so reconnect it before then.
          </span>
          <Link to={`/connectors/${account.connectorId}`} className={buttonClass()}>
            Reconnect now
          </Link>
        </div>
      ))}
      {groups.map(({ connector, accounts: groupAccounts }) => (
        <section key={connector.id} className="flex flex-col gap-2.5">
          <h2 className="font-display text-lg font-bold">{connector.name}</h2>
          <div className="overflow-x-auto">
            <table className="bg-panel border-line w-full min-w-[640px] border-separate border-spacing-0 overflow-clip rounded-[14px] border text-sm">
              <thead>
                <tr className="text-muted text-left text-xs font-semibold tracking-wide uppercase">
                  <th scope="col" className="w-[38%] px-4 py-3">Account</th>
                  <th scope="col" className="w-[18%] px-4 py-3">Status</th>
                  <th scope="col" className="w-[22%] px-4 py-3">Left today</th>
                  <th scope="col" className="w-[22%] px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {groupAccounts.map((account) => (
                  <AccountTableRow key={account.id} account={account} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

/** Today's tightest allowance, in words. */
function describeBudget(account: AccountSummary): string {
  if (account.status === "needs_reconnect") return "—";
  const tightest = [...account.budgets].sort((a, b) => a.remainingCount / a.limit - b.remainingCount / b.limit)[0];
  if (!tightest) return "No daily cap";
  return `${tightest.remainingCount.toLocaleString()} of ${tightest.limit.toLocaleString()} ${tightest.action === "post" ? "posts" : tightest.action}`;
}

function AccountTableRow({ account }: { account: AccountSummary }) {
  const { reloadBootstrap } = useBootstrap();
  const navigate = useNavigate();
  const [isRenaming, setIsRenaming] = useState(false);
  const [label, setLabel] = useState(account.label);
  const [error, setError] = useState<string | null>(null);
  const handle = account.username ? `@${account.username}` : (account.displayName ?? account.platformUserId);
  const needsReconnect = account.status === "needs_reconnect";
  const isExpiringSoon = account.reconnectInDays !== null && account.reconnectInDays <= RECONNECT_WARNING_DAYS;

  async function rename(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await callApi("PATCH /api/accounts/:accountId", { params: { accountId: account.id }, body: { label } });
      setIsRenaming(false);
      reloadBootstrap();
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "Couldn't rename it. Try again.");
    }
  }

  async function disconnect() {
    if (!window.confirm(`Disconnect ${account.label}? Posts waiting to go to it will be stopped. Posts already published stay where they are.`)) return;
    try {
      await callApi("DELETE /api/accounts/:accountId", { params: { accountId: account.id } });
      reloadBootstrap();
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "Couldn't disconnect it. Try again.");
    }
  }

  return (
    <tr>
      <th scope="row" className="border-line border-t px-4 py-3 text-left font-normal">
        {isRenaming ? (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => void rename(event)}>
            <input aria-label="Label" className={`${INPUT_CLASS} max-w-60`} value={label} maxLength={60} autoFocus onChange={(e) => setLabel(e.target.value)} />
            <button type="submit" className={buttonClass("primary")}>
              Save
            </button>
            <button type="button" className={buttonClass()} onClick={() => (setIsRenaming(false), setLabel(account.label))}>
              Cancel
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">{account.label}</span>
            <span className="text-muted text-[13px]">{handle}</span>
          </div>
        )}
        {error ? (
          <div className="mt-2">
            <Notice tone="bad" role="alert">
              {error}
            </Notice>
          </div>
        ) : null}
      </th>
      <td className="border-line border-t px-4 py-3">
        {needsReconnect ? (
          <Pill tone="bad">Needs reconnect</Pill>
        ) : isExpiringSoon ? (
          <Pill tone="warn">Reconnect in {account.reconnectInDays} days</Pill>
        ) : (
          <Pill tone="ok">Active</Pill>
        )}
      </td>
      <td className="border-line border-t px-4 py-3">{describeBudget(account)}</td>
      <td className="border-line border-t px-4 py-3 text-right">
        <div className="flex justify-end gap-2">
          {needsReconnect || isExpiringSoon ? (
            <button type="button" className={buttonClass(needsReconnect ? "primary" : "secondary")} onClick={() => void navigate(`/connectors/${account.connectorId}`)}>
              Reconnect
            </button>
          ) : (
            <button type="button" className={buttonClass()} onClick={() => setIsRenaming(true)} aria-label={`Rename ${account.label}`}>
              Rename
            </button>
          )}
          <button type="button" className={buttonClass()} onClick={() => void disconnect()} aria-label={`Disconnect ${account.label}`}>
            Disconnect
          </button>
        </div>
      </td>
    </tr>
  );
}
