// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** API routes that work even with blocking configuration problems: the setup state. */
import { Hono } from "hono";
import type { SetupState } from "../../shared/api";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";

/** Whether yt-mcp can run yet, and the blocking problems if not. */
export async function readSetupState(env: Env): Promise<SetupState> {
  const blockingProblems = (await readConfigurationProblems(env)).filter((problem) => problem.severity === "blocking");
  const codes = blockingProblems.map((problem) => problem.code);
  return {
    isReady: blockingProblems.length === 0,
    configurationProblems: blockingProblems,
    // A blocking missing or weak key means nothing is saved yet, so a new key loses nothing. On a
    // mismatch the old key must come back instead.
    needsEncryptionKey: codes.includes("encryption_key_missing") || codes.includes("encryption_key_weak"),
    needsMcpKey: codes.includes("mcp_key_missing") || codes.includes("mcp_key_weak"),
  };
}

/** The public /api routes. */
export const publicRoutes = new Hono<AppEnv>();

publicRoutes.get("/setup", async (c) => c.json(await readSetupState(c.env)));
