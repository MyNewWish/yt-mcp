// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Settings (design: Settings). */
import { useState } from "react";
import { callApi, readFormError } from "../api";
import { INPUT_CLASS } from "../components/field-input";
import { Card, Code, Notice, PageTitle } from "../components/ui";
import { formatZoneOffset } from "../../shared/wall-time";
import { useBootstrap } from "../session";

/** The Settings page. */
export function SettingsPage() {
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-6 pt-8 pb-14">
      <PageTitle title="Settings" />
      <TimeZoneCard />
      <McpClientsCard />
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

/** How an AI client connects: the endpoint and the key it sends. */
function McpClientsCard() {
  const mcpUrl = `${window.location.origin}/mcp`;
  return (
    <Card>
      <h2 id="mcp" className="font-display text-lg font-bold">
        AI assistants (MCP)
      </h2>
      <p className="m-0 text-sm leading-relaxed">
        Add <Code>{mcpUrl}</Code> to Claude Code, Claude Desktop or another MCP client as a Streamable HTTP server, with the header{" "}
        <Code>Authorization: Bearer &lt;MCP_KEY&gt;</Code>. From a container, use <Code>host.docker.internal</Code> instead of{" "}
        <Code>localhost</Code>. Each client shows on the Activity page under its own name.
      </p>
    </Card>
  );
}

