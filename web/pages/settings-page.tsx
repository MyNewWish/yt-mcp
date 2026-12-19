// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Settings (design: Settings). */
import { useState, type FormEvent } from "react";
import type { SettingsInput } from "../../shared/api";
import { callApi, readFormError } from "../api";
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
        Show times in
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

/** One labelled text input. */
function TextField({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (value: string) => void; type?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold">
      {label}
      <input className={INPUT_CLASS} type={type} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} />
    </label>
  );
}

/** Who may sign in: the allowed emails, and the optional GitHub sign-in app. The Google client is the YouTube Connector App. */
function SignInCard() {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const { allowedEmails, githubClientId } = bootstrap.settings;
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

  function saveGitHub(event: FormEvent) {
    event.preventDefault();
    void save({ github: { clientId: githubId, clientSecret: githubSecret } }, "Saved the GitHub app.");
  }

  return (
    <Card>
      <h2 id="sign-in" className="font-display text-lg font-bold">
        Sign-in
      </h2>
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

