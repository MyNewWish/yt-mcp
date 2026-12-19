// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The setup page: shown until the configuration works, and then for first-run setup, which needs the
 * code from yt-mcp's log. Keys never go in here: they belong in `.dev.vars` or the container's environment.
 */
import { useState, type FormEvent } from "react";
import { MIN_ENCRYPTION_KEY_LENGTH, type ConfigurationProblemCode, type SetupState } from "../../shared/api";
import { callApi, readFormError, type FormError } from "../api";
import { Footer } from "../components/footer";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Card, Code, CopyField, Logo, Notice } from "../components/ui";

/** A new key made in the browser: 32 random bytes as base64, like `npm run generate-key`. Never sent to the Worker. */
function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

/** Problems the key cards below already explain, so "What to fix" doesn't repeat them. */
const EXPLAINED_BY_KEYS: readonly ConfigurationProblemCode[] = ["encryption_key_weak", "mcp_key_missing", "mcp_key_weak"];

/** One key to add, with a freshly generated value. */
function KeyCard({ name, purpose }: { name: string; purpose: string }) {
  const [key] = useState(generateKey);
  return (
    <Card>
      <h2 className="font-display text-xl font-bold">
        Add <Code>{name}</Code>
      </h2>
      <p className="text-[15px] leading-relaxed">
        {purpose} It needs at least {MIN_ENCRYPTION_KEY_LENGTH} characters. This one was just made in your browser and not sent anywhere;{" "}
        <Code>npm run generate-key</Code> makes one too.
      </p>
      <CopyField value={key} />
    </Card>
  );
}

/** One labelled input. */
function Field({ label, value, onChange, type = "text", hint }: { label: string; value: string; onChange: (value: string) => void; type?: string; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold">
      {label}
      <input className={INPUT_CLASS} type={type} value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" spellCheck={false} />
      {hint ? <span className="text-muted text-[13px] font-normal">{hint}</span> : null}
    </label>
  );
}

/** First-run setup: the code from the log, the Google client, who may sign in, and optionally GitHub. */
function FirstRunSetup({ setup }: { setup: SetupState }) {
  const [code, setCode] = useState("");
  const [googleId, setGoogleId] = useState("");
  const [googleSecret, setGoogleSecret] = useState("");
  const [emails, setEmails] = useState("");
  const [githubId, setGithubId] = useState("");
  const [githubSecret, setGithubSecret] = useState("");
  const [error, setError] = useState<FormError | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const { redirectUris } = setup.setup;

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsSaving(true);
    try {
      const github = githubId.trim() || githubSecret.trim() ? { clientId: githubId, clientSecret: githubSecret } : undefined;
      await callApi("PUT /api/setup", {
        body: { code, google: { clientId: googleId, clientSecret: googleSecret }, allowedEmails: emails.split(/[\s,;]+/).filter(Boolean), github },
      });
      setIsSaved(true);
    } catch (caught) {
      setError(readFormError(caught));
    } finally {
      setIsSaving(false);
    }
  }

  if (isSaved) {
    return (
      <Card>
        <h2 className="font-display text-xl font-bold">Saved</h2>
        <p className="text-[15px] leading-relaxed">Sign in with one of the emails you listed. The first sign-in closes setup, and its code stops working.</p>
        <a className={`${buttonClass("primary")} self-start`} href="/sign-in">
          Sign in
        </a>
      </Card>
    );
  }
  return (
    <form className="flex flex-col gap-6" onSubmit={(event) => void save(event)}>
      <Card>
        <h2 className="font-display text-xl font-bold">1. The setup code</h2>
        <p className="text-[15px] leading-relaxed">
          yt-mcp printed it to its log. Run <Code>docker compose logs yt-mcp</Code> (or look at the <Code>npm run dev</Code> output) and find{" "}
          <Code>yt-mcp setup code</Code>. Only someone who can read the log can set yt-mcp up.
        </p>
        <Field label="Setup code" value={code} onChange={setCode} />
      </Card>
      <Card>
        <h2 className="font-display text-xl font-bold">2. Your Google OAuth client</h2>
        <p className="text-[15px] leading-relaxed">
          One client serves both sign-in and YouTube uploads. In the Google Cloud console, create a <b>Web application</b> OAuth client (with the YouTube
          Data API v3 enabled; see <Code>docs/connectors/youtube.md</Code>) and add both <b>Authorized redirect URIs</b>:
        </p>
        <CopyField value={redirectUris.youtube} />
        <CopyField value={redirectUris.google} />
        <Field label="Client ID" value={googleId} onChange={setGoogleId} hint="Ends in .apps.googleusercontent.com." />
        <Field label="Client secret" value={googleSecret} onChange={setGoogleSecret} type="password" />
      </Card>
      <Card>
        <h2 className="font-display text-xl font-bold">3. Who may sign in</h2>
        <p className="text-[15px] leading-relaxed">The emails allowed into the dashboard and to approve AI clients. Separate them with spaces or commas.</p>
        <Field label="Allowed emails" value={emails} onChange={setEmails} />
      </Card>
      <Card>
        <h2 className="font-display text-xl font-bold">4. GitHub sign-in (optional)</h2>
        <p className="text-[15px] leading-relaxed">
          To also sign in with GitHub, create an OAuth App under GitHub <b>Settings › Developer settings</b> with this callback URL:
        </p>
        <CopyField value={redirectUris.github} />
        <Field label="Client ID" value={githubId} onChange={setGithubId} />
        <Field label="Client secret" value={githubSecret} onChange={setGithubSecret} type="password" />
      </Card>
      {error ? (
        <Notice tone="bad" role="alert">
          {error.message}
        </Notice>
      ) : null}
      <button type="submit" className={`${buttonClass("primary")} self-start`} disabled={isSaving}>
        {isSaving ? "Saving…" : "Save and continue"}
      </button>
    </form>
  );
}

/** Shows what is missing and how to fix it, then first-run setup. */
export function SetupPage({ setup }: { setup: SetupState }) {
  if (setup.isReady && setup.setup.isOpen) {
    return (
      <div className="flex min-h-screen flex-col">
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-14">
          <Logo />
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-4xl leading-tight font-bold">Set up yt-mcp</h1>
            <p className="text-muted text-base leading-relaxed">Connect your Google client and choose who may sign in. You do this once.</p>
          </div>
          {setup.signInProviders.length > 0 ? (
            <Notice tone="info">
              Setup was saved already. <a href="/sign-in">Sign in</a> to finish, or save it again below.
            </Notice>
          ) : null}
          <FirstRunSetup setup={setup} />
        </main>
        <Footer />
      </div>
    );
  }
  const otherProblems = setup.configurationProblems.filter((problem) => !EXPLAINED_BY_KEYS.includes(problem.code));
  return (
    <div className="flex min-h-screen flex-col">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-14">
        <Logo />
        <div className="flex flex-col gap-2">
          <h1 className="font-display text-4xl leading-tight font-bold">Almost there: add your keys</h1>
          <p className="text-muted text-base leading-relaxed">
            Put each key below in <Code>.dev.vars</Code> (or pass it to the container as an environment variable), start yt-mcp again, then
            reload this page.
          </p>
        </div>
        {setup.needsEncryptionKey ? (
          <KeyCard name="ENCRYPTION_KEY" purpose="It protects every saved login and Connector App secret. Keep a copy: changing it later means connecting everything again." />
        ) : null}
        {setup.needsMcpKey ? <KeyCard name="MCP_KEY" purpose="AI clients send it as a bearer token to use the MCP endpoint." /> : null}
        {otherProblems.length > 0 ? (
          <Card>
            <h2 className="font-display text-xl font-bold">What to fix</h2>
            <ul className="flex flex-col gap-3 text-[15px] leading-relaxed">
              {otherProblems.map((problem) => (
                <li key={`${problem.variable} ${problem.message}`} className="flex flex-col gap-1">
                  <span>
                    <Code>{problem.variable}</Code> {problem.message}
                  </span>
                  <span className="text-muted">{problem.fix}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </main>
      <Footer />
    </div>
  );
}
