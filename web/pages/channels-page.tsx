// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Connected Channels, grouped by Connector, and the Connections (sign-ins) that reach them (design: Channels). */
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { ChannelSummary } from "../../shared/api";
import type { Connection } from "../../shared/domain";
import { ApiRequestError, callApi, useApi } from "../api";
import { formatWhen } from "../format";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Notice, PageTitle, Pill } from "../components/ui";
import { useBootstrap } from "../session";

/** Days ahead at which a coming reconnect gets a notice. */
const RECONNECT_WARNING_DAYS = 7;

/** Every connected Channel. */
export function ChannelsPage() {
  const { bootstrap } = useBootstrap();
  const { channels, connectors } = bootstrap;
  const groups = connectors.map((p) => ({ connector: p, channels: channels.filter((a) => a.connectorId === p.id) })).filter((g) => g.channels.length > 0);
  const expiring = channels.filter((a) => a.status === "active" && a.reconnectInDays !== null && a.reconnectInDays <= RECONNECT_WARNING_DAYS);
  const nameOf = (connectorId: string) => connectors.find((p) => p.id === connectorId)?.name ?? connectorId;

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
      <PageTitle
        title="Channels"
        lead={
          channels.length === 0
            ? "No channels yet. Set up a connector, then connect as many channels as you like."
            : `${channels.length} channel${channels.length === 1 ? "" : "s"} on ${groups.length} connector${groups.length === 1 ? "" : "s"}. Labels are yours, to tell similar channels apart.`
        }
        action={
          <Link to="/connectors" className={`${buttonClass("primary")} px-4.5`}>
            Connect a channel
          </Link>
        }
      />
      {expiring.map((channel) => (
        <div key={channel.id} role="status" className="bg-warn-bg text-warn flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm leading-normal">
          <span className="flex-[1_1_320px]">
            <b>
              {nameOf(channel.connectorId)} · {channel.label}
            </b>{" "}
            stops working in {channel.reconnectInDays} day{channel.reconnectInDays === 1 ? "" : "s"}. {nameOf(channel.connectorId)} logins can't renew
            themselves, so reconnect it before then.
          </span>
          <Link to={`/connectors/${channel.connectorId}`} className={buttonClass()}>
            Reconnect now
          </Link>
        </div>
      ))}
      {groups.map(({ connector, channels: groupChannels }) => (
        <section key={connector.id} className="flex flex-col gap-2.5">
          <h2 className="font-display text-lg font-bold">{connector.name}</h2>
          <div className="overflow-x-auto">
            <table className="bg-panel border-line w-full min-w-[640px] border-separate border-spacing-0 overflow-clip rounded-[14px] border text-sm">
              <thead>
                <tr className="text-muted text-left text-xs font-semibold tracking-wide uppercase">
                  <th scope="col" className="w-[38%] px-4 py-3">Channel</th>
                  <th scope="col" className="w-[18%] px-4 py-3">Status</th>
                  <th scope="col" className="w-[22%] px-4 py-3">Left today</th>
                  <th scope="col" className="w-[22%] px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {groupChannels.map((channel) => (
                  <ChannelTableRow key={channel.id} channel={channel} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <ConnectionsSection />
    </div>
  );
}

/** The sign-ins behind the Channels. A Channel several reach uses the newest working one. */
function ConnectionsSection() {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const connections = useApi("GET /api/connections", {}, bootstrap.channels.map((c) => `${c.id}:${c.status}`).join());
  const [error, setError] = useState<string | null>(null);
  const labelOf = (id: string) => bootstrap.channels.find((c) => c.id === id)?.label ?? id;
  const nameOf = (connectorId: string) => bootstrap.connectors.find((p) => p.id === connectorId)?.name ?? connectorId;

  async function disconnect(connection: Connection) {
    const only = connection.channelIds.filter((id) => !connections.data?.some((other) => other.id !== connection.id && other.channelIds.includes(id)));
    const loses = only.length > 0 ? ` ${only.map(labelOf).join(", ")} will be removed, and posts waiting to go to them stopped.` : " Every channel it reaches stays, through your other sign-ins.";
    if (!window.confirm(`Disconnect this ${nameOf(connection.connectorId)} sign-in? Its login is deleted.${loses}`)) return;
    try {
      await callApi("DELETE /api/connections/:connectionId", { params: { connectionId: connection.id } });
      setError(null);
      reloadBootstrap();
      connections.reload();
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "Couldn't disconnect it. Try again.");
    }
  }

  if (!connections.data || connections.data.length === 0) return null;
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="connections-title">
      <h2 id="connections-title" className="font-display text-lg font-bold">
        Connections
      </h2>
      <p className="text-muted text-sm">Each sign-in you connected. A channel several reach uses the newest one that works, and the others if it stops.</p>
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
      <ul className="bg-panel border-line flex flex-col overflow-clip rounded-[14px] border text-sm">
        {connections.data.map((connection) => (
          <li key={connection.id} className="border-line flex flex-wrap items-center gap-3 border-t px-4 py-3 first:border-t-0">
            <div className="flex flex-[1_1_320px] flex-col gap-0.5">
              <span className="font-semibold">{connection.channelIds.map(labelOf).join(", ") || "No channels"}</span>
              <span className="text-muted text-[13px]">
                {nameOf(connection.connectorId)} sign-in · connected {formatWhen(connection.connectedAt, bootstrap.settings.timezone)}
              </span>
            </div>
            {connection.status === "needs_reconnect" ? <Pill tone="bad">Needs reconnect</Pill> : <Pill tone="ok">Active</Pill>}
            <div className="flex gap-2">
              {connection.status === "needs_reconnect" ? (
                <Link to={`/connectors/${connection.connectorId}`} className={buttonClass("primary")}>
                  Reconnect
                </Link>
              ) : null}
              <button type="button" className={buttonClass()} onClick={() => void disconnect(connection)}>
                Disconnect
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Today's tightest allowance, in words. */
function describeBudget(channel: ChannelSummary): string {
  if (channel.status === "needs_reconnect") return "—";
  const tightest = [...channel.budgets].sort((a, b) => a.remainingCount / a.limit - b.remainingCount / b.limit)[0];
  if (!tightest) return "No daily cap";
  return `${tightest.remainingCount.toLocaleString()} of ${tightest.limit.toLocaleString()} ${tightest.action === "post" ? "posts" : tightest.action}`;
}

function ChannelTableRow({ channel }: { channel: ChannelSummary }) {
  const { reloadBootstrap } = useBootstrap();
  const navigate = useNavigate();
  const [isRenaming, setIsRenaming] = useState(false);
  const [label, setLabel] = useState(channel.label);
  const [error, setError] = useState<string | null>(null);
  const handle = channel.username ? `@${channel.username}` : (channel.displayName ?? channel.platformUserId);
  const needsReconnect = channel.status === "needs_reconnect";
  const isExpiringSoon = channel.reconnectInDays !== null && channel.reconnectInDays <= RECONNECT_WARNING_DAYS;

  async function rename(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await callApi("PATCH /api/channels/:channelId", { params: { channelId: channel.id }, body: { label } });
      setIsRenaming(false);
      reloadBootstrap();
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "Couldn't rename it. Try again.");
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
            <button type="button" className={buttonClass()} onClick={() => (setIsRenaming(false), setLabel(channel.label))}>
              Cancel
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">{channel.label}</span>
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
          <Pill tone="warn">Reconnect in {channel.reconnectInDays} days</Pill>
        ) : channel.isPaused ? (
          <Pill tone="warn">Paused</Pill>
        ) : (
          <Pill tone="ok">Active</Pill>
        )}
      </td>
      <td className="border-line border-t px-4 py-3">{describeBudget(channel)}</td>
      <td className="border-line border-t px-4 py-3 text-right">
        <div className="flex justify-end gap-2">
          {needsReconnect || isExpiringSoon ? (
            <button type="button" className={buttonClass(needsReconnect ? "primary" : "secondary")} onClick={() => void navigate(`/connectors/${channel.connectorId}`)}>
              Reconnect
            </button>
          ) : (
            <button type="button" className={buttonClass()} onClick={() => setIsRenaming(true)} aria-label={`Rename ${channel.label}`}>
              Rename
            </button>
          )}
          <Link to={`/channels/${channel.id}`} className={buttonClass()} aria-label={`Settings of ${channel.label}`}>
            Settings
          </Link>
        </div>
      </td>
    </tr>
  );
}
