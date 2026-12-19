// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { ActivityEntry } from "../../shared/api";
import { callApi, useApi } from "../api";
import { buttonClass, Card, Notice, PageTitle, Pill } from "../components/ui";
import { formatWhen } from "../format";
import { useBootstrap } from "../session";

/** A plain sentence for an entry, e.g. "Posted a video". */
function describeEntry(entry: ActivityEntry): string {
  const detail = entry.detail ?? {};
  const label = entry.target?.label ? ` ${entry.target.label}` : "";
  switch (entry.action) {
    case "sign_in":
      return `Signed in with ${detail.signInProvider === "github" ? "GitHub" : "Google"}`;
    case "sign_in_refused":
      return "Sign-in refused";
    case "sign_out":
      return "Signed out";
    case "post_create":
      return "Posted a video";
    case "post_delete":
      return "Deleted a Post";
    case "post_retry":
      return "Retried a Post";
    case "post_media_delete":
      return "Deleted a failed Post's video";
    case "channel_connect":
      return `Connected Channel${label}`;
    case "channel_update":
      return `Renamed Channel${label}`;
    case "connection_remove":
      return `Disconnected${label}`;
    case "connector_app_save":
      return `Saved the${label} Connector App`;
    case "connector_app_remove":
      return `Removed the${label} Connector App`;
    case "settings_update":
      return Array.isArray(detail.settings) ? `Changed settings: ${detail.settings.join(", ")}` : "Changed settings";
    case "media_upload":
      return "Uploaded Media";
    case "mcp_client_approve":
      return `Approved AI client${label}`;
    case "mcp_client_deny":
      return `Refused AI client${label}`;
    case "mcp_client_revoke":
      return `Revoked AI client${label}`;
  }
}

/** Where the entry's target can be opened, while it still exists. */
function findTargetPath(entry: ActivityEntry): string | null {
  if (!entry.target?.id || entry.isTargetDeleted) return null;
  switch (entry.target.kind) {
    case "post":
      return `/posts/${entry.target.id}`;
    case "channel":
      return "/channels";
    case "connector_app":
      return `/connectors/${entry.target.id}`;
    default:
      return null;
  }
}

/** The first 60 characters are enough to tell a laptop from a phone; the full text is in the tooltip. */
function shortenUserAgent(userAgent: string): string {
  return userAgent.length > 60 ? `${userAgent.slice(0, 60)}…` : userAgent;
}

/** The Activity, newest first. */
export function ActivityPage() {
  const { bootstrap } = useBootstrap();
  const firstPage = useApi("GET /api/activity", {});
  const [olderEntries, setOlderEntries] = useState<ActivityEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  useEffect(() => {
    setOlderEntries([]);
    setNextCursor(firstPage.data?.nextCursor ?? null);
  }, [firstPage.data]);

  async function loadOlder() {
    if (!nextCursor) return;
    setIsLoadingOlder(true);
    try {
      const page = await callApi("GET /api/activity", { query: { cursor: nextCursor } });
      setOlderEntries((items) => [...items, ...page.items]);
      setNextCursor(page.nextCursor);
      setLoadError(null);
    } catch {
      setLoadError("Older entries couldn't be loaded. Try again.");
    } finally {
      setIsLoadingOlder(false);
    }
  }

  const items = [...(firstPage.data?.items ?? []), ...olderEntries];
  const timezone = bootstrap.settings.timezone;

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
      <PageTitle title="Activity" lead="What the dashboard and AI clients did in yt-mcp. Entries are kept for 90 days." />
      {firstPage.error || loadError ? (
        <Notice tone="bad" role="alert">
          {firstPage.error?.message ?? loadError}
        </Notice>
      ) : null}
      <Card>
        {firstPage.data && items.length === 0 ? <p className="text-muted m-0 text-sm">Nothing has been recorded yet. Entries are kept for 90 days.</p> : null}
        {items.map((entry) => {
          const path = findTargetPath(entry);
          const isFlagged = entry.outcome === "failed";
          return (
            <div key={entry.id} className="border-line flex flex-wrap items-start gap-x-4 gap-y-2 border-t py-3.5 first:border-t-0 first:pt-0">
              <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="font-semibold">{describeEntry(entry)}</b>
                  {isFlagged ? <Pill tone="bad">Failed</Pill> : null}
                </div>
                {entry.outcome === "failed" && entry.failure ? <span className="text-bad text-sm">{entry.failure}</span> : null}
                <span className="text-muted text-[13px]">
                  {formatWhen(entry.at, timezone)} · {entry.via === "mcp" ? (entry.clientName ?? "AI client") : "Dashboard"}
                  {entry.email ? ` · ${entry.email}` : ""}
                  {entry.ip ? ` · ${entry.ip}` : ""}
                  {entry.country ? ` (${entry.country})` : ""}
                </span>
                {entry.userAgent ? (
                  <span className="text-muted text-[13px]" title={entry.userAgent}>
                    {shortenUserAgent(entry.userAgent)}
                  </span>
                ) : null}
              </div>
              {path ? (
                <Link to={path} className={buttonClass()}>
                  Open
                </Link>
              ) : null}
            </div>
          );
        })}
        {nextCursor ? (
          <div>
            <button type="button" className={buttonClass()} disabled={isLoadingOlder} onClick={() => void loadOlder()}>
              Load older
            </button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
