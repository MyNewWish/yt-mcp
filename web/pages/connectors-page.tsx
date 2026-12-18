// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The Connectors grid (design: Connectors). */
import { Link } from "react-router";
import type { ChannelSummary, ConnectorSummary } from "../../shared/api";
import { ConnectorMark } from "../components/connector-mark";
import { buttonClass, PageTitle, Pill, type Tone } from "../components/ui";
import { useBootstrap } from "../session";

/** Days ahead at which a coming reconnect is worth a warning. */
const RECONNECT_WARNING_DAYS = 7;

function describeStatus(connector: ConnectorSummary, channels: ChannelSummary[]): { label: string; tone: Tone; action: string } {
  if (!connector.isAppConfigured) return { label: "Needs a developer app", tone: "info", action: "Set up" };
  if (connector.channelCount === 0) return { label: "Connect a channel", tone: "info", action: "Connect" };
  if (channels.some((a) => a.status === "needs_reconnect")) return { label: "Needs reconnect", tone: "bad", action: "Manage" };
  const soonest = Math.min(...channels.map((a) => a.reconnectInDays ?? Infinity));
  if (soonest <= RECONNECT_WARNING_DAYS) return { label: `Reconnect in ${soonest} day${soonest === 1 ? "" : "s"}`, tone: "warn", action: "Manage" };
  return { label: "Ready", tone: "ok", action: "Manage" };
}

/** Counts channels in words: "No channels yet", "1 channel", "2 channels". */
export function describeChannelCount(count: number): string {
  if (count === 0) return "No channels yet";
  return `${count} channel${count === 1 ? "" : "s"}`;
}

/** Every Connector with its state and the way in. */
export function ConnectorsPage() {
  const { bootstrap } = useBootstrap();
  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
      <PageTitle
        title="Connectors"
        lead="YouTube needs your own Google Cloud app. Set it up once, then connect as many channels as you like."
      />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
        {bootstrap.connectors.map((connector) => {
          const status = describeStatus(connector, bootstrap.channels.filter((a) => a.connectorId === connector.id));
          return (
            <article key={connector.id} className="bg-panel border-line flex flex-col gap-3.5 rounded-[14px] border p-5">
              <div className="flex items-center gap-3">
                <ConnectorMark connectorId={connector.id} name={connector.name} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="font-display text-lg font-bold">{connector.name}</h2>
                  <span className="text-muted text-[13px]">{describeChannelCount(connector.channelCount)}</span>
                </div>
              </div>
              <p className="text-muted m-0 flex-auto text-sm leading-normal">{connector.summary}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Pill tone={status.tone}>{status.label}</Pill>
                <Link to={connector.setupUrl} className={buttonClass()} aria-label={`${status.action} ${connector.name}`}>
                  {status.action}
                </Link>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
