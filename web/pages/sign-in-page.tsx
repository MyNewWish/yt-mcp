// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Sign in with Google or GitHub; explains why a sign-in was refused. */
import { useLocation, useSearchParams } from "react-router";
import type { SetupState, SignInProviderId } from "../../shared/api";
import { Footer, GitHubIcon } from "../components/footer";
import { Code, Logo, Notice } from "../components/ui";

const NAMES: Record<SignInProviderId, string> = { google: "Google", github: "GitHub" };

/** What each refusal from /auth/:signInProvider/callback means. */
const ERROR_MESSAGES: Record<string, string> = {
  not_allowed: "That email isn't allowed to sign in here. An allowed email can add it in Settings.",
  not_verified: "That email isn't verified yet. Verify it with Google or GitHub, then try again.",
  expired: "That sign-in took too long or was already used. Try again.",
  denied: "Sign-in was cancelled.",
  failed: "Google or GitHub didn't answer properly. Try again in a moment.",
};

/** The message for a refusal; app_rejected names the redirect URI to check, since retrying won't help. */
function describeError(error: string, provider: string | null, setup: SetupState) {
  const rejected = provider === "google" || provider === "github" ? provider : null;
  if (error !== "app_rejected" || !rejected) return ERROR_MESSAGES[error] ?? ERROR_MESSAGES.failed;
  return (
    <>
      {NAMES[rejected]} rejected yt-mcp's sign-in app, so trying again won't help. Check its client ID and secret, and that its redirect URIs include{" "}
      <Code>{setup.setup.redirectUrls[rejected]}</Code>. Locked out? Start yt-mcp with <Code>YT_MCP_SETUP=1</Code> to set it up again.
    </>
  );
}

/** The sign-in page. */
export function SignInPage({ setup }: { setup: SetupState }) {
  const [search] = useSearchParams();
  const location = useLocation();
  const error = search.get("error");
  const returnTo = location.pathname === "/sign-in" ? "/" : `${location.pathname}${location.search}`;
  return (
    <div className="flex min-h-screen flex-col">
      <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center gap-7 px-6 py-16">
        <div className="flex justify-center">
          <Logo size={36} />
        </div>
        <section className="bg-panel border-line flex flex-col gap-5 rounded-2xl border p-8">
          <div className="flex flex-col gap-1.5 text-center">
            <h1 className="font-display text-[26px] font-bold">Sign in</h1>
            <p className="text-muted text-[15px]">Only the allowed emails can sign in.</p>
          </div>
          {error ? (
            <Notice tone="bad" role="alert">
              {describeError(error, search.get("provider"), setup)}
            </Notice>
          ) : null}
          {setup.signInProviders.map((provider) => (
            <a
              key={provider}
              href={`/auth/${provider}/start?returnTo=${encodeURIComponent(returnTo)}`}
              className={
                provider === "github"
                  ? "bg-text text-bg flex min-h-12 items-center justify-center gap-2.5 rounded-[10px] text-[15px] font-semibold no-underline"
                  : "bg-panel text-text border-line flex min-h-12 items-center justify-center gap-2.5 rounded-[10px] border text-[15px] font-semibold no-underline"
              }
            >
              {provider === "github" ? <GitHubIcon size={20} /> : <GoogleIcon />}
              Continue with {NAMES[provider]}
            </a>
          ))}
        </section>
      </main>
      <Footer />
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.6a4.8 4.8 0 0 1-2.1 3.1v2.6h3.4c2-1.8 3.1-4.5 3.1-7.5" />
      <path fill="#34A853" d="M12 22c2.8 0 5.2-.9 6.9-2.5l-3.4-2.6c-.9.6-2.1 1-3.5 1-2.7 0-5-1.8-5.8-4.3H2.7v2.7A10 10 0 0 0 12 22" />
      <path fill="#FBBC05" d="M6.2 13.6a6 6 0 0 1 0-3.8V7.1H2.7a10 10 0 0 0 0 8.9z" />
      <path fill="#EA4335" d="M12 6c1.5 0 2.9.5 4 1.5l3-3A10 10 0 0 0 2.7 7.1l3.5 2.7C7 7.8 9.3 6 12 6" />
    </svg>
  );
}
