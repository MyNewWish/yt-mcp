// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Configuration checks: the one place every environment variable and the data folder are checked. Each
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

/** Where secrets are set, as the start of a fix. */
const SECRETS_PAGE = "Open the container's environment (or your shell's, for `npm run dev`)";

/** One check: the problems it finds, if any. */
type ConfigurationCheck = (env: Env) => ConfigurationProblem[] | Promise<ConfigurationProblem[]>;

/** Builds a problem of one severity. */
type ProblemBuilder = (code: ConfigurationProblemCode, variable: string, message: string, fix: string) => ConfigurationProblem;

const buildBlockingProblem: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "blocking", message, fix });

const buildWarning: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "warning", message, fix });

const checkEncryptionKey: ConfigurationCheck = async (env) => {
  const makeKey = "Make one with `npm run generate-key` or use the key offered on the setup page";
  // Unset, yt-mcp makes its own (ensureEncryptionKey): only a weak key from the environment is a problem.
  if (!env.ENCRYPTION_KEY || env.ENCRYPTION_KEY.length >= MIN_ENCRYPTION_KEY_LENGTH) return [];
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

/** The problem that stopped the data folder opening at start (see openEnv), named by its path. */
export function describeDataFolderProblem(code: "data_folder_unwritable" | "database_unusable", path: string): ConfigurationProblem {
  if (code === "data_folder_unwritable") {
    return buildBlockingProblem(
      code,
      path,
      "yt-mcp can't write to its data folder, so it can't run.",
      "Give the container's user (uid 1000) write access to the folder: for a folder from the host, run `sudo chown -R 1000:1000` on it; for a Docker volume, run `docker run --rm -v <volume>:/data busybox chown -R 1000:1000 /data`. Then start yt-mcp again.",
    );
  }
  return buildBlockingProblem(
    code,
    path,
    "yt-mcp's database won't open or update, so it can't run. Its error is in the log.",
    "Stop yt-mcp, then restore the database file from a backup, or move it (with its -wal and -shm files) out of the data folder to start fresh. Then start yt-mcp again.",
  );
}

const checkDataFolder: ConfigurationCheck = (env) => (env.DATA_FOLDER_PROBLEM ? [env.DATA_FOLDER_PROBLEM] : []);

/** Every check, in the order problems are listed. Add a check here for each new variable. */
const CONFIGURATION_CHECKS: ConfigurationCheck[] = [checkDataFolder, checkEncryptionKey, checkKeyMatch];

/** Every configuration problem with this Env. */
export async function checkConfiguration(env: Env): Promise<ConfigurationProblem[]> {
  return (await Promise.all(CONFIGURATION_CHECKS.map((check) => check(env)))).flat();
}

/** Problems already logged by this process, so each one is logged once. */
const loggedProblems = new Set<string>();

/** Logs each problem with the `yt-mcp config:` prefix. Without `isEveryRun`, only problems this process hasn't logged yet. */
export function logConfigurationProblems(problems: ConfigurationProblem[], { isEveryRun = false } = {}): void {
  for (const problem of problems) {
    const key = `${problem.code}\n${problem.variable}\n${problem.message}`;
    if (!isEveryRun && loggedProblems.has(key)) continue;
    loggedProblems.add(key);
    const log = problem.severity === "blocking" ? console.error : console.warn;
    log(`yt-mcp config: ${problem.severity} ${problem.variable}: ${problem.message} ${problem.fix}`);
  }
}

/** Checks the configuration and logs what this process hasn't logged yet. */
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
