// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Settings (design: Settings). */
import { useState, type FormEvent } from "react";
import type { McpClient, SettingsInput } from "../../shared/api";
import { callApi, readFormError, useApi } from "../api";
import { formatWhen } from "../format";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Card, Code, Notice, PageTitle } from "../components/ui";
import { formatZoneOffset } from "../../shared/wall-time";
import { useBootstrap } from "../session";

/** The Settings page. */
export function SettingsPage() {
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-6 pt-8 pb-14">
      <PageTitle title="Settings" />
      <TimeZoneCard />
      <SignInCard />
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
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [typed, setTyped] = useState(current);

  async function change(timezone: string) {
    setError(null);
    setIsSaved(false);
    try {
      await callApi("PATCH /api/settings", { body: { timezone } });
      setTyped(timezone);
      setIsSaved(true);
      reloadBootstrap();
    } catch (caught) {
      setError(readFormError(caught).message);
    }
  }

  /** Saves as soon as the text is a known zone, whatever its case; the list filters as you type. */
  function onType(value: string) {
    setTyped(value);
    const match = zones.find((zone) => zone.toLowerCase() === value.trim().toLowerCase());
    if (match && match !== current) void change(match);
  }

  const isUnknown = typed.trim() !== "" && !zones.some((zone) => zone.toLowerCase() === typed.trim().toLowerCase());

  return (
    <Card>
      <h2 id="time-zone" className="font-display text-lg font-bold">
        Time zone
      </h2>
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        Show times in
        <input
          className={INPUT_CLASS}
          list="time-zone-list"
          value={typed}
          placeholder="Type a city or region, e.g. Los_Angeles"
          onChange={(e) => onType(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => (isUnknown || typed.trim() === "" ? setTyped(current) : undefined)}
          autoComplete="off"
          spellCheck={false}
        />
        <datalist id="time-zone-list">
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {formatZoneOffset(zone)}
            </option>
          ))}
        </datalist>
        <span className="text-muted text-[13px] font-normal">
          Now {current} ({formatZoneOffset(current)}). {isUnknown ? "No zone has that name yet; keep typing or pick one from the list." : ""}
        </span>
      </label>
      {browserZone && browserZone !== current && zones.includes(browserZone) ? (
        <button type="button" className={`${buttonClass()} self-start`} onClick={() => void change(browserZone)}>
          Use this browser's zone ({browserZone})
        </button>
      ) : null}
      {isSaved ? <Notice tone="ok" role="status">Saved. Times now show in {current}.</Notice> : null}
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
    </Card>
  );
}

/** One labelled text input. */
function TextField({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (value: string) => void; type?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold">
      {label}
      <input className={INPUT_CLASS} type={type} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} />
    </label>
  );
}

/** What turning sign-in off risks, said before it is done. */
const OPEN_ACCESS_RISK =
  "With no sign-in, anything that can reach yt-mcp's port, including an AI in a devcontainer, can use the dashboard and the MCP: change Channels, delete Posts and upload videos.";

/**
 * How people get in: sign-in or none, the allowed emails, and the optional GitHub sign-in app. The Google
 * client is the YouTube Connector App.
 */
function SignInCard() {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const { allowedEmails, githubClientId, accessMode } = bootstrap.settings;
  const [emails, setEmails] = useState(allowedEmails.join(", "));
  const [githubId, setGithubId] = useState("");
  const [githubSecret, setGithubSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function save(body: SettingsInput, message: string) {
    setError(null);
    setSaved(null);
    try {
      await callApi("PATCH /api/settings", { body });
      setSaved(message);
      setGithubId("");
      setGithubSecret("");
      reloadBootstrap();
    } catch (caught) {
      setError(readFormError(caught).message);
    }
  }

  function saveEmails(event: FormEvent) {
    event.preventDefault();
    void save({ allowedEmails: emails.split(/[\s,;]+/).filter(Boolean) }, "Saved. Removed emails are signed out at once.");
  }

  function turnSignInOff() {
    if (!window.confirm(`Turn sign-in off? ${OPEN_ACCESS_RISK}`)) return;
    void save({ access: "open" }, "Sign-in is off.");
  }

  // The bootstrap reload that follows answers 401, so the dashboard asks the person switching to sign in.
  function turnSignInOn() {
    void save({ access: "sign_in", allowedEmails: emails.split(/[\s,;]+/).filter(Boolean) }, "Sign-in is on. Sign in to go on.");
  }

  function saveGitHub(event: FormEvent) {
    event.preventDefault();
    void save({ github: { clientId: githubId, clientSecret: githubSecret } }, "Saved the GitHub app.");
  }

  return (
    <Card>
      <h2 id="sign-in" className="font-display text-lg font-bold">
        Sign-in
      </h2>
      {accessMode === "open" ? (
        <>
          <Notice tone="warn">{OPEN_ACCESS_RISK}</Notice>
          <p className="m-0 text-sm leading-relaxed">
            To turn sign-in on, list at least one allowed email below. Google sign-in uses your Google client; GitHub is optional. You sign in right after.
          </p>
          <button type="button" className={`${buttonClass("primary")} self-start`} onClick={turnSignInOn}>
            Turn sign-in on
          </button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="m-0 flex-[1_1_260px] text-sm leading-relaxed">The dashboard and AI clients need sign-in with Google or GitHub as an allowed email.</p>
          <button type="button" className={buttonClass("danger")} onClick={turnSignInOff}>
            Turn sign-in off
          </button>
        </div>
      )}
      <form className="flex flex-col gap-3" onSubmit={saveEmails}>
        <TextField label="Allowed emails (separate them with spaces or commas)" value={emails} onChange={setEmails} />
        <button type="submit" className={`${buttonClass("primary")} self-start`}>
          Save emails
        </button>
      </form>
      <form className="flex flex-col gap-3" onSubmit={saveGitHub}>
        <p className="m-0 text-sm leading-relaxed">
          {githubClientId ? (
            <>
              GitHub sign-in uses the OAuth App <Code>{githubClientId}</Code>. Enter another to replace it.
            </>
          ) : (
            <>GitHub sign-in is off. To turn it on, add a GitHub OAuth App.</>
          )}{" "}
          Its callback URL is <Code>{`${window.location.origin}/auth/github/callback`}</Code>.
        </p>
        <TextField label="GitHub client ID" value={githubId} onChange={setGithubId} />
        <TextField label="GitHub client secret" value={githubSecret} onChange={setGithubSecret} type="password" />
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={buttonClass("primary")}>
            {githubClientId ? "Replace GitHub app" : "Add GitHub app"}
          </button>
          {githubClientId ? (
            <button type="button" className={buttonClass("danger")} onClick={() => void save({ github: null }, "Removed the GitHub app.")}>
              Remove GitHub app
            </button>
          ) : null}
        </div>
      </form>
      {saved ? (
        <Notice tone="ok" role="status">
          {saved}
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
    </Card>
  );
}

/** How an AI client connects; with sign-in, also the clients approved so far, with Revoke. */
function McpClientsCard() {
  const { bootstrap } = useBootstrap();
  return bootstrap.settings.accessMode === "open" ? <OpenMcpCard /> : <ApprovedMcpClientsCard />;
}

/** With no sign-in, AI clients connect with no token and no approval. */
function OpenMcpCard() {
  return (
    <Card>
      <h2 id="mcp" className="font-display text-lg font-bold">
        AI assistants (MCP)
      </h2>
      <p className="m-0 text-sm leading-relaxed">
        Add <Code>{`${window.location.origin}/mcp`}</Code> to Claude Code, Claude Desktop or another MCP client as a Streamable HTTP server. With no
        sign-in it connects without a browser step. From a container, use <Code>host.docker.internal</Code> instead of <Code>localhost</Code>.
      </p>
      <p className="text-muted m-0 text-sm">Approved clients are listed here when sign-in is on; any approved before keep their access then.</p>
    </Card>
  );
}

function ApprovedMcpClientsCard() {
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
      <p className="m-0 text-sm leading-relaxed">
        Add <Code>{mcpUrl}</Code> to Claude Code, Claude Desktop or another MCP client as a Streamable HTTP server. It opens your browser to sign in
        here and approve it. From a container, use <Code>host.docker.internal</Code> instead of <Code>localhost</Code>.
      </p>
      {clients.error ? <Notice tone="bad">{clients.error.message}</Notice> : null}
      {clients.data?.length === 0 ? <p className="text-muted m-0 text-sm">No AI clients approved yet.</p> : null}
      {clients.data?.map((client) => (
        <div key={client.id} className="border-line flex flex-wrap items-center gap-3 border-t pt-3">
          <span className="flex flex-[1_1_260px] flex-col text-sm">
            <b>{client.name}</b>
            <span className="text-muted text-[13px]">
              Approved {formatWhen(client.createdAt, bootstrap.settings.timezone)} by {client.approvedByEmail}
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
