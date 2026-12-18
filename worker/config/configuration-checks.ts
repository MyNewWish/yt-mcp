// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Configuration checks: the one place every Worker variable, secret and binding is checked. Each
 * check turns the Env into configuration problems; a message names the variable and never its value.
 */
import {
  MIN_ENCRYPTION_KEY_LENGTH,
  type ConfigurationProblem,
  type ConfigurationProblemCode,
} from "../../shared/api";
import { findEncryptedSample } from "../channels/encrypted-sample";
import type { Env } from "../env";
import { checkKeyMatch } from "./key-check";
import { createErrorResponse } from "../http/errors";

/** Bindings the Worker can't run without, as named in wrangler.jsonc. */
const REQUIRED_BINDINGS = ["DB", "MEDIA", "DELIVERY", "CONNECTION", "MAINTENANCE", "ASSETS"] as const;

/** Where secrets are set, as the start of a fix. */
const SECRETS_PAGE = "Open `.dev.vars` (or the container's environment)";

/** One check: the problems it finds, if any. */
type ConfigurationCheck = (env: Env) => ConfigurationProblem[] | Promise<ConfigurationProblem[]>;

/** Builds a problem of one severity. */
type ProblemBuilder = (code: ConfigurationProblemCode, variable: string, message: string, fix: string) => ConfigurationProblem;

const buildBlockingProblem: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "blocking", message, fix });

const buildWarning: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "warning", message, fix });

const checkEncryptionKey: ConfigurationCheck = async (env) => {
  const makeKey = "Make one with `npm run generate-key` or use the key offered on the setup page";
  if (!env.ENCRYPTION_KEY) {
    return [
      buildBlockingProblem(
        "encryption_key_missing",
        "ENCRYPTION_KEY",
        "ENCRYPTION_KEY isn't set. It protects saved logins and Connector App secrets.",
        `${makeKey}, then ${SECRETS_PAGE} and add it as the secret ENCRYPTION_KEY.`,
      ),
    ];
  }
  if (env.ENCRYPTION_KEY.length >= MIN_ENCRYPTION_KEY_LENGTH) return [];
  const message = `ENCRYPTION_KEY is shorter than ${MIN_ENCRYPTION_KEY_LENGTH} characters, so it's easy to guess.`;
  // Changing the key would disconnect what's already saved, so then it's only a warning.
  const hasEncryptedData = env.DB ? (await findEncryptedSample(env.DB)) !== null : false;
  if (!hasEncryptedData) return [buildBlockingProblem("encryption_key_weak", "ENCRYPTION_KEY", message, `${makeKey}, then ${SECRETS_PAGE} and replace ENCRYPTION_KEY.`)];
  return [
    buildWarning(
      "encryption_key_weak",
      "ENCRYPTION_KEY",
      `${message} It protects every saved login and Connector App secret.`,
      `${makeKey} and replace ENCRYPTION_KEY when you're ready. Changing it means reconnecting each Channel and saving each Connector App again.`,
    ),
  ];
};

const checkMcpKey: ConfigurationCheck = (env) => {
  const makeKey = "Make one with `npm run generate-key` or use the key offered on the setup page";
  if (!env.MCP_KEY) {
    return [buildBlockingProblem("mcp_key_missing", "MCP_KEY", "MCP_KEY isn't set. AI clients send it to use the MCP endpoint.", `${makeKey}, then ${SECRETS_PAGE} and add it as MCP_KEY.`)];
  }
  if (env.MCP_KEY.length >= MIN_ENCRYPTION_KEY_LENGTH) return [];
  return [buildBlockingProblem("mcp_key_weak", "MCP_KEY", `MCP_KEY is shorter than ${MIN_ENCRYPTION_KEY_LENGTH} characters, so it's easy to guess.`, `${makeKey}, then ${SECRETS_PAGE} and replace MCP_KEY.`)];
};

const checkBindings: ConfigurationCheck = (env) =>
  REQUIRED_BINDINGS.filter((name) => !env[name]).map((name) =>
    buildBlockingProblem("binding_missing", name, `The ${name} binding is missing, so yt-mcp can't run.`, `Restore the ${name} binding in wrangler.jsonc as in the repository's copy, and start yt-mcp again.`),
  );

/** Every check, in the order problems are listed. Add a check here for each new variable or binding. */
const CONFIGURATION_CHECKS: ConfigurationCheck[] = [checkBindings, checkEncryptionKey, checkKeyMatch, checkMcpKey];

/** Every configuration problem with this Env. */
export async function checkConfiguration(env: Env): Promise<ConfigurationProblem[]> {
  return (await Promise.all(CONFIGURATION_CHECKS.map((check) => check(env)))).flat();
}

/** Problems already logged by this isolate, so each one is logged once. */
const loggedProblems = new Set<string>();

/** Logs each problem with the `yt-mcp config:` prefix. Without `isEveryRun`, only problems this isolate hasn't logged yet. */
export function logConfigurationProblems(problems: ConfigurationProblem[], { isEveryRun = false } = {}): void {
  for (const problem of problems) {
    const key = `${problem.code}\n${problem.variable}\n${problem.message}`;
    if (!isEveryRun && loggedProblems.has(key)) continue;
    loggedProblems.add(key);
    const log = problem.severity === "blocking" ? console.error : console.warn;
    log(`yt-mcp config: ${problem.severity} ${problem.variable}: ${problem.message} ${problem.fix}`);
  }
}

/** Checks the configuration and logs what this isolate hasn't logged yet. */
export async function readConfigurationProblems(env: Env): Promise<ConfigurationProblem[]> {
  const problems = await checkConfiguration(env);
  logConfigurationProblems(problems);
  return problems;
}

/**
 * Refuses a request while a blocking problem remains: without sign-in, the setup page is the only thing
 * yt-mcp shows until its configuration works. The setup state itself always answers.
 */
export async function refuseUntilConfigured(env: Env): Promise<Response | null> {
  const blocking = (await readConfigurationProblems(env)).filter((problem) => problem.severity === "blocking");
  if (blocking.length === 0) return null;
  const mismatch = blocking.find((problem) => problem.code === "key_mismatch");
  if (mismatch) return createErrorResponse("key_mismatch", `${mismatch.message} ${mismatch.fix}`);
  return createErrorResponse("not_configured", `yt-mcp isn't set up yet: ${blocking.map((problem) => problem.variable).join(", ")}. Open the dashboard to see what to fix.`);
}
