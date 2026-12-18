// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The public setup page: shown until sign-in works. It has no inputs (spec, user story 8). Its wording matches the README's Configuration table. */
import { useState } from "react";
import { CLOUDFLARE_SECRETS_PATH, CLOUDFLARE_SECRETS_URL, MIN_ENCRYPTION_KEY_LENGTH, type ConfigurationProblemCode, type SetupState } from "../../shared/api";
import { Footer } from "../components/footer";
import { Card, Code, CopyField, Logo, Pill } from "../components/ui";

/** A new ENCRYPTION_KEY made in the browser: 32 random bytes as base64, like `npm run generate-key`. Never sent to the Worker. */
function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

/** Problems the step cards below already explain, so "What to fix" doesn't repeat them. */
const EXPLAINED_BY_STEPS: readonly ConfigurationProblemCode[] = ["allowlist_missing", "encryption_key_missing", "sign_in_app_missing"];

/** Step 1: the two secrets every instance needs, with a freshly generated ENCRYPTION_KEY when one is needed. */
function RequiredSecretsCard({ needsAllowedEmails, needsEncryptionKey }: { needsAllowedEmails: boolean; needsEncryptionKey: boolean }) {
  const [key] = useState(generateKey);
  return (
    <Card>
      <h2 className="font-display text-xl font-bold">Step 1 · Who may sign in, and the encryption key</h2>
      <p className="text-[15px] leading-relaxed">
        In the Cloudflare dashboard, under <a href={CLOUDFLARE_SECRETS_URL} target="_blank" rel="noreferrer">{CLOUDFLARE_SECRETS_PATH}</a>, add these. Choose type <b>Secret</b> for <Code>ENCRYPTION_KEY</Code>; <Code>ALLOWED_EMAILS</Code> can be <b>Text</b>:
      </p>
      <ul className="flex flex-col gap-3 text-[15px] leading-relaxed">
        {needsAllowedEmails ? (
          <li>
            <Code>ALLOWED_EMAILS</Code>: the email addresses that may sign in, separated by commas, for example{" "}
            <Code>you@example.com,friend@example.com</Code>. Use the address your GitHub or Google account has verified.
          </li>
        ) : null}
        {needsEncryptionKey ? (
          <li className="flex flex-col gap-2">
            <span>
              <Code>ENCRYPTION_KEY</Code>: this key, just made in your browser and not sent anywhere. It needs at least{" "}
              {MIN_ENCRYPTION_KEY_LENGTH} characters; <Code>npm run generate-key</Code> makes one too.
            </span>
            <CopyField value={key} />
            <span className="text-muted text-sm">
              Keep a copy somewhere safe. The key protects every saved login and Connector App secret: changing it later means reconnecting
              each Account and saving each Connector App again.
            </span>
          </li>
        ) : null}
      </ul>
      <p className="text-muted text-sm leading-relaxed">Saving a secret redeploys your yt-mcp in a few seconds. Then reload this page.</p>
    </Card>
  );
}

/** Shows what is missing and how to create a sign-in app. */
export function SetupPage({ setup }: { setup: SetupState }) {
  const hasApp = setup.signInProviders.length > 0;
  const codes = setup.configurationProblems.map((problem) => problem.code);
  const needsAllowedEmails = codes.includes("allowlist_missing");
  const needsRequiredSecrets = needsAllowedEmails || setup.needsEncryptionKey;
  const otherProblems = setup.configurationProblems.filter((problem) => !EXPLAINED_BY_STEPS.includes(problem.code));
  return (
    <div className="flex min-h-screen flex-col">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-14">
        <Logo />
        <div className="flex flex-col gap-2">
          <h1 className="font-display text-4xl leading-tight font-bold">Almost there: add your secrets</h1>
          <p className="text-muted text-base leading-relaxed">
            Your instance is deployed, but nobody can sign in yet. Nothing can be entered on this page: the secrets go into Cloudflare, so a
            stranger who finds this address can't set it up for you.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Pill tone="ok">✓ Deployed</Pill>
          <Pill tone={needsRequiredSecrets ? "warn" : "ok"}>{needsRequiredSecrets ? "Allowed emails or key missing" : "✓ Allowed emails and key set"}</Pill>
          <Pill tone={hasApp ? "ok" : "warn"}>{hasApp ? "✓ Sign-in app set" : "Sign-in app missing"}</Pill>
        </div>

        {needsRequiredSecrets ? <RequiredSecretsCard needsAllowedEmails={needsAllowedEmails} needsEncryptionKey={setup.needsEncryptionKey} /> : null}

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

        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="font-display text-xl font-bold">Step 2, option A · Sign in with GitHub</h2>
            <span className="text-muted text-[13px]">About 3 minutes</span>
          </div>
          <ol className="flex list-decimal flex-col gap-4 pl-5 text-[15px] leading-relaxed">
            <li>
              Open <a href="https://github.com/settings/developers">GitHub › Settings › Developer settings › OAuth Apps</a> and click{" "}
              <b>New OAuth App</b>.
            </li>
            <li>
              <div className="flex flex-col gap-2">
                <span>
                  Set <b>Homepage URL</b> to this instance's address and <b>Authorization callback URL</b> to:
                </span>
                <CopyField value={setup.callbackUrls.github} />
              </div>
            </li>
            <li>
              Click <b>Register application</b>, then <b>Generate a new client secret</b>.
            </li>
            <li>
              In the Cloudflare dashboard, under <a href={CLOUDFLARE_SECRETS_URL} target="_blank" rel="noreferrer">{CLOUDFLARE_SECRETS_PATH}</a>, add two secrets:{" "}
              <Code>AUTH_GITHUB_ID</Code> (the Client ID) and <Code>AUTH_GITHUB_SECRET</Code> (the secret).
            </li>
            <li>Reload this page. It turns into the sign-in page.</li>
          </ol>
        </Card>

        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="font-display text-xl font-bold">Step 2, option B · Sign in with Google</h2>
            <span className="text-muted text-[13px]">About 5 minutes</span>
          </div>
          <p className="text-[15px] leading-relaxed">
            In <a href="https://console.cloud.google.com/apis/credentials">Google Cloud › Credentials</a>, create an <b>OAuth client ID</b> of
            type <b>Web application</b> with this redirect URI, then add <Code>AUTH_GOOGLE_ID</Code> and <Code>AUTH_GOOGLE_SECRET</Code> the
            same way.
          </p>
          <CopyField value={setup.callbackUrls.google} />
        </Card>

        <p className="text-muted text-sm leading-relaxed">
          Only the addresses in <Code>ALLOWED_EMAILS</Code> can sign in, whichever option you pick. To change who can sign in, edit that
          secret on the same Cloudflare page.
        </p>
      </main>
      <Footer />
    </div>
  );
}
