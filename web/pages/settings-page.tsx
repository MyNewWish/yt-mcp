// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Settings (design: Settings). */
import { useState } from "react";
import { CLOUDFLARE_SECRETS_PATH, R2_FREE_STORAGE_GB, type McpClient } from "../../shared/api";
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
      <EmailCard />
      <MediaStorageCard />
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

/** Notification emails: on with who sends and receives and a test button, or off with how to turn it on. */
/** Bytes as GB with two decimals. */
function describeGb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** Stored Media against the limit, and how to raise it. */
function MediaStorageCard() {
  const { bootstrap } = useBootstrap();
  const { usedBytes, limitBytes } = bootstrap.settings.mediaStorage;
  const share = limitBytes > 0 ? usedBytes / limitBytes : 1;
  const tone = share >= 1 ? "bad" : share >= 0.8 ? "warn" : "ok";
  return (
    <Card>
      <div className="flex items-center gap-2.5">
        <h2 id="media-storage" className="font-display text-lg font-bold">
          Media storage
        </h2>
        <Pill tone={tone}>
          {describeGb(usedBytes)} of {describeGb(limitBytes)}
        </Pill>
      </div>
      <p className="m-0 text-sm leading-relaxed">
        Uploads are refused once stored Media would pass the limit. Files are deleted as soon as every Delivery of their Post has
        published, so space frees up by itself. To allow more, set the secret <Code>MEDIA_STORAGE_LIMIT_GB</Code> (in GB) under{" "}
        <b>{CLOUDFLARE_SECRETS_PATH}</b>. R2 is free up to {R2_FREE_STORAGE_GB} GB per account and bills beyond that.
      </p>
    </Card>
  );
}

function EmailCard() {
  const { bootstrap } = useBootstrap();
  const status = bootstrap.settings.email;
  const [result, setResult] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [isSending, setIsSending] = useState(false);

  async function sendTest() {
    setIsSending(true);
    setResult(null);
    try {
      await callApi("POST /api/settings/test-email");
      setResult({ tone: "ok", text: `Sent at ${formatTime(Date.now(), bootstrap.settings.timezone)}. Check your inbox.` });
    } catch (caught) {
      setResult({ tone: "bad", text: readFormError(caught).message });
    } finally {
      setIsSending(false);
    }
  }

  return (
    <Card>
      <div className="flex items-center gap-2.5">
        <h2 id="email" className="font-display text-lg font-bold">
          Notification emails
        </h2>
        <Pill tone={status.isConfigured ? "ok" : "plain"}>{status.isConfigured ? "On" : "Off"}</Pill>
      </div>
      {status.isConfigured ? (
        <>
          <p className="m-0 text-sm">
            Fanout emails you when a delivery fails after 3 tries, when an account needs reconnecting, and 7 days before a login expires. Notifications within 10 minutes come as one email.
          </p>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">From</dt>
            <dd className="m-0">{status.from}</dd>
            <dt className="text-muted">To</dt>
            <dd className="m-0">{status.recipients.join(", ")}</dd>
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass()} disabled={isSending} onClick={() => void sendTest()}>
              Send a test email
            </button>
            {result?.tone === "ok" ? (
              <span role="status" className="text-muted text-sm">
                {result.text}
              </span>
            ) : null}
          </div>
          {result?.tone === "bad" ? (
            <Notice tone="bad" role="alert">
              {result.text}
            </Notice>
          ) : null}
        </>
      ) : (
        <>
          <p className="m-0 text-sm">
            Email is off, so failures only show here and on the bell. To turn it on you need a domain on Cloudflare with Email Service, and only addresses you've verified there can receive Notification emails.
          </p>
          <ol className="m-0 flex flex-col gap-1 pl-5 text-sm">
            <li>
              Onboard your domain in <b>Email Service</b> and verify each address that should get Notification emails.
            </li>
            <li>
              Add the <Code>EMAIL</Code> binding to <Code>wrangler.jsonc</Code>: <Code>{'"send_email": [{ "name": "EMAIL" }]'}</Code>.
            </li>
            <li>
              Set the secret <Code>EMAIL_FROM</Code>: a sender address on that domain. Optionally set <Code>NOTIFY_EMAILS</Code>: who gets
              Notification emails, separated by commas (without it, they go to <Code>ALLOWED_EMAILS</Code>). Then deploy again.
            </li>
          </ol>
          <a className="text-accent text-sm font-semibold" href="https://developers.cloudflare.com/email-service/" target="_blank" rel="noreferrer">
            Cloudflare Email Service guide ↗
          </a>
        </>
      )}
    </Card>
  );
}
