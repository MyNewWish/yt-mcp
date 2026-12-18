// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The setup page: shown until the configuration works. It has no inputs: keys go into `.dev.vars` or the container's environment. */
import { useState } from "react";
import { MIN_ENCRYPTION_KEY_LENGTH, type ConfigurationProblemCode, type SetupState } from "../../shared/api";
import { Footer } from "../components/footer";
import { Card, Code, CopyField, Logo } from "../components/ui";

/** A new key made in the browser: 32 random bytes as base64, like `npm run generate-key`. Never sent to the Worker. */
function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

/** Problems the key cards below already explain, so "What to fix" doesn't repeat them. */
const EXPLAINED_BY_KEYS: readonly ConfigurationProblemCode[] = ["encryption_key_missing", "encryption_key_weak", "mcp_key_missing", "mcp_key_weak"];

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

/** Shows what is missing and how to fix it. */
export function SetupPage({ setup }: { setup: SetupState }) {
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
