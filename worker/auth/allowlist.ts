// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { SetupState, SignInProvider } from "../../shared/api";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { Env } from "../env";

/** A comma-separated list of emails, trimmed and lower case. */
export function parseEmailList(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

/** Whether this email may sign in. Read from the secret on every call, so a change applies at once. */
export function isEmailAllowed(env: Env, email: string): boolean {
  return parseEmailList(env.ALLOWED_EMAILS).includes(email.trim().toLowerCase());
}

/** Sign-in apps whose id and secret are both set. */
export function listSignInProviders(env: Env): SignInProvider[] {
  const providers: SignInProvider[] = [];
  if (env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET) providers.push("github");
  if (env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET) providers.push("google");
  return providers;
}

/** Whether anyone can sign in yet, and the blocking problems if not. */
export async function readSetupState(env: Env, origin: string): Promise<SetupState> {
  const blockingProblems = (await readConfigurationProblems(env)).filter((problem) => problem.severity === "blocking");
  return {
    isSignInConfigured: blockingProblems.length === 0,
    signInProviders: listSignInProviders(env),
    configurationProblems: blockingProblems,
    // A blocking missing or weak key means nothing is saved yet, so a new key loses nothing. On a
    // mismatch the old key must come back instead.
    needsEncryptionKey: blockingProblems.some((problem) => problem.code === "encryption_key_missing" || problem.code === "encryption_key_weak"),
    callbackUrls: { github: `${origin}/auth/github/callback`, google: `${origin}/auth/google/callback` },
  };
}
