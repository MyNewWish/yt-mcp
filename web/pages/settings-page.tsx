// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Settings (design: Settings). */
import { useState } from "react";
import { type McpClient } from "../../shared/api";
import { callApi, readFormError, useApi } from "../api";
import { formatAgo, formatDay, formatTime } from "../format";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Card, Code, Notice, PageTitle, Pill } from "../components/ui";
import { formatZoneOffset } from "../../shared/wall-time";
import { useBootstrap } from "../session";

/** The Settings page. */
export function SettingsPage() {
  const { bootstrap } = useBootstrap();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signOut = async () => {
    setIsSigningOut(true);
    await callApi("POST /api/session/sign-out").catch(() => null);
    window.location.assign("/sign-in");
  };
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-6 pt-8 pb-14">
      <PageTitle title="Settings" />
      <TimeZoneCard />
      <McpClientsCard />
      <Card>
        <h2 className="font-display text-lg font-bold">You</h2>
        <div className="flex flex-wrap items-center gap-3.5">
          <span className="flex-[1_1_260px] text-sm">
            Signed in as <b>{bootstrap.user.email}</b>
          </span>
          <button type="button" className={buttonClass()} onClick={() => void signOut()} disabled={isSigningOut}>
            Sign out
          </button>
        </div>
      </Card>
    </div>
  );
}

/** Every time zone the browser knows, with UTC first. */
function listTimeZones(): string[] {
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return ["UTC", ...zones.filter((zone) => zone !== "UTC")];
}

function TimeZoneCard() {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const [error, setError] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const current = bootstrap.settings.timezone;
  const zones = listTimeZones();

  async function change(timezone: string) {
    setError(null);
    setIsSaved(false);
    try {
      await callApi("PATCH /api/settings", { body: { timezone } });
      setIsSaved(true);
      reloadBootstrap();
    } catch (caught) {
      setError(readFormError(caught).message);
    }
  }

  return (
    <Card>
      <h2 id="time-zone" className="font-display text-lg font-bold">
        Time zone
      </h2>
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        Show and schedule times in
        <select className={INPUT_CLASS} value={current} onChange={(e) => void change(e.target.value)}>
          {(zones.includes(current) ? zones : [current, ...zones]).map((zone) => (
            <option key={zone} value={zone}>
              {zone} ({formatZoneOffset(zone)})
            </option>
          ))}
        </select>
      </label>
      {isSaved ? <Notice tone="ok" role="status">Saved. Times now show in {current}.</Notice> : null}
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
    </Card>
  );
}

/** AI apps (MCP clients) the user approved, with Revoke. */
function McpClientsCard() {
  const { bootstrap } = useBootstrap();
  const clients = useApi("GET /api/mcp-clients");
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const mcpUrl = `${window.location.origin}/mcp`;

  async function revoke(client: McpClient) {
    setError(null);
    setRevokingId(client.id);
    try {
      await callApi("DELETE /api/mcp-clients/:mcpClientId", { params: { mcpClientId: client.id } });
      clients.reload();
    } catch (caught) {
      setError(readFormError(caught).message);
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <Card>
      <h2 id="mcp" className="font-display text-lg font-bold">
        AI assistants (MCP)
      </h2>
      <p className="m-0 text-sm">
        Add <Code>{mcpUrl}</Code> to Claude, Cursor or another MCP client. It asks you to sign in here and approve it.
      </p>
      {clients.error ? <Notice tone="bad">{clients.error.message}</Notice> : null}
      {clients.data?.length === 0 ? <p className="text-muted m-0 text-sm">No apps approved yet.</p> : null}
      {clients.data?.map((client) => (
        <div key={client.id} className="border-line flex flex-wrap items-center gap-3 border-t pt-3">
          <span className="flex flex-[1_1_260px] flex-col text-sm">
            <b>{client.name}</b>
            <span className="text-muted text-[13px]">
              Approved {formatDay(client.createdAt, bootstrap.settings.timezone)}
              {client.lastUsedAt ? ` · last used ${formatAgo(client.lastUsedAt)}` : " · not used yet"}
              {client.authorizedByEmail !== bootstrap.user.email ? ` · by ${client.authorizedByEmail}` : ""}
            </span>
          </span>
          <button type="button" className={buttonClass()} disabled={revokingId === client.id} onClick={() => void revoke(client)}>
            Revoke
          </button>
        </div>
      ))}
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
    </Card>
  );
}

