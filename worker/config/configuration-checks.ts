// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Configuration checks: the one place every Worker variable, secret and binding is checked. Each
 * check turns the Env into configuration problems; a message names the variable and never its value.
 */
import {
  CLOUDFLARE_SECRETS_PATH,
  DEFAULT_MEDIA_STORAGE_LIMIT_GB,
  MIN_ENCRYPTION_KEY_LENGTH,
  R2_FREE_STORAGE_GB,
  SIGN_IN_APPS,
  type ConfigurationProblem,
  type ConfigurationProblemCode,
} from "../../shared/api";
import { findEncryptedSample } from "../accounts/encrypted-sample";
import type { Env } from "../env";
import { parseMediaStorageLimitGb } from "../media/storage-limit";
import { checkKeyMatch } from "./key-check";

/** Bindings the Worker can't run without, as named in wrangler.jsonc. */
const REQUIRED_BINDINGS = ["DB", "MEDIA", "OAUTH_KV", "DELIVERY", "ACCOUNT", "ASSETS"] as const;

/** Where secrets are set in the Cloudflare dashboard, as the start of a fix. */
const SECRETS_PAGE = `In the Cloudflare dashboard, open ${CLOUDFLARE_SECRETS_PATH}`;

/** Deliberately loose: something@something.something. */
const EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** One check: the problems it finds, if any. */
type ConfigurationCheck = (env: Env) => ConfigurationProblem[] | Promise<ConfigurationProblem[]>;

/** Builds a problem of one severity. */
type ProblemBuilder = (code: ConfigurationProblemCode, variable: string, message: string, fix: string) => ConfigurationProblem;

const buildBlockingProblem: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "blocking", message, fix });

const buildWarning: ProblemBuilder = (code, variable, message, fix) => ({ code, variable, severity: "warning", message, fix });

/** Problems with a comma-separated email list: wrong separators, or entries that aren't addresses (named by position). */
function checkEmailList(variable: string, text: string, buildProblem: ProblemBuilder): ConfigurationProblem[] {
  if (/[;\n\r]/.test(text)) {
    return [
      buildProblem("email_list_invalid", variable, `${variable} is separated by semicolons or new lines, so it reads as one address.`, `${SECRETS_PAGE} and separate the addresses in ${variable} with commas.`),
    ];
  }
  const entries = text.split(",").map((entry) => entry.trim());
  return entries.flatMap((entry, index) =>
    entry && !EMAIL_PATTERN.test(entry)
      ? [buildProblem("email_list_invalid", variable, `Entry ${index + 1} of ${variable} isn't an email address.`, `${SECRETS_PAGE} and correct entry ${index + 1} of ${variable}.`)]
      : [],
  );
}

const checkAllowlist: ConfigurationCheck = (env) => {
  if (!env.ALLOWED_EMAILS?.trim()) {
    return [
      buildBlockingProblem(
        "allowlist_missing",
        "ALLOWED_EMAILS",
        "ALLOWED_EMAILS isn't set, so nobody can sign in.",
        `${SECRETS_PAGE} and add ALLOWED_EMAILS: the addresses that may sign in, separated by commas.`,
      ),
    ];
  }
  return checkEmailList("ALLOWED_EMAILS", env.ALLOWED_EMAILS, buildBlockingProblem);
};

const checkEncryptionKey: ConfigurationCheck = async (env) => {
  const makeKey = "Make one with `npm run generate-key` or use the key offered on the setup page";
  if (!env.ENCRYPTION_KEY) {
    return [
      buildBlockingProblem(
        "encryption_key_missing",
        "ENCRYPTION_KEY",
        "ENCRYPTION_KEY isn't set. It protects saved logins and Provider App secrets.",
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
      `${message} It protects every saved login and Provider App secret.`,
      `${makeKey} and replace ENCRYPTION_KEY when you're ready. Changing it means reconnecting each Account and saving each Provider App again.`,
    ),
  ];
};

const checkSignInApps: ConfigurationCheck = (env) => {
  const apps = Object.values(SIGN_IN_APPS);
  const isSet = (name: (typeof apps)[number]["idVariable" | "secretVariable"]) => Boolean(env[name]);
  const hasCompleteApp = apps.some((app) => isSet(app.idVariable) && isSet(app.secretVariable));
  const halfSetApps = apps.filter((app) => isSet(app.idVariable) !== isSet(app.secretVariable));
  if (!hasCompleteApp && halfSetApps.length === 0) {
    return [
      buildBlockingProblem(
        "sign_in_app_missing",
        "AUTH_GITHUB_* or AUTH_GOOGLE_*",
        "No sign-in app is set, so nobody can sign in.",
        `Create a GitHub or Google sign-in app as shown on the setup page, then ${SECRETS_PAGE} and add AUTH_GITHUB_ID and AUTH_GITHUB_SECRET, or AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET.`,
      ),
    ];
  }
  const buildProblem = hasCompleteApp ? buildWarning : buildBlockingProblem;
  return halfSetApps.map((app) => {
    const [present, missing] = isSet(app.idVariable) ? [app.idVariable, app.secretVariable] : [app.secretVariable, app.idVariable];
    return buildProblem(
      "sign_in_app_incomplete",
      missing,
      `${present} is set but ${missing} isn't, so the ${app.name} sign-in button is hidden.`,
      `${SECRETS_PAGE} and add ${missing} from your ${app.name} sign-in app, or remove ${present}.`,
    );
  });
};

const checkEmail: ConfigurationCheck = (env) => {
  const problems: ConfigurationProblem[] = [];
  if (env.EMAIL_FROM && !env.EMAIL) {
    problems.push(buildWarning("email_incomplete", "EMAIL", "EMAIL_FROM is set but the EMAIL binding isn't, so Notification emails are off.", 'Add `"send_email": [{ "name": "EMAIL" }]` to wrangler.jsonc and deploy again, or remove EMAIL_FROM.'));
  }
  if (env.EMAIL && !env.EMAIL_FROM) {
    problems.push(buildWarning("email_incomplete", "EMAIL_FROM", "The EMAIL binding is set but EMAIL_FROM isn't, so Notification emails are off.", `${SECRETS_PAGE} and add EMAIL_FROM: a sender address on a domain onboarded to Email Service.`));
  }
  if (env.EMAIL_FROM && !EMAIL_PATTERN.test(env.EMAIL_FROM.trim())) {
    problems.push(buildWarning("email_from_invalid", "EMAIL_FROM", "EMAIL_FROM isn't an email address, so Notification emails can't be sent.", `${SECRETS_PAGE} and correct EMAIL_FROM.`));
  }
  if (env.NOTIFY_EMAILS) problems.push(...checkEmailList("NOTIFY_EMAILS", env.NOTIFY_EMAILS, buildWarning));
  return problems;
};

const checkMediaStorageLimit: ConfigurationCheck = (env) => {
  if (env.MEDIA_STORAGE_LIMIT_GB === undefined || env.MEDIA_STORAGE_LIMIT_GB.trim() === "") return [];
  const gb = parseMediaStorageLimitGb(env.MEDIA_STORAGE_LIMIT_GB);
  if (gb === null) {
    return [
      buildWarning(
        "media_storage_limit_invalid",
        "MEDIA_STORAGE_LIMIT_GB",
        `MEDIA_STORAGE_LIMIT_GB isn't a positive number, so the default of ${DEFAULT_MEDIA_STORAGE_LIMIT_GB} GB applies.`,
        `${SECRETS_PAGE} and set MEDIA_STORAGE_LIMIT_GB to a number of GB, such as 5, or remove it.`,
      ),
    ];
  }
  if (gb > R2_FREE_STORAGE_GB) {
    return [
      buildWarning(
        "media_storage_limit_above_free_tier",
        "MEDIA_STORAGE_LIMIT_GB",
        `MEDIA_STORAGE_LIMIT_GB is above R2's free ${R2_FREE_STORAGE_GB} GB, so storing that much may be billed: R2 keeps working past its free tier and charges for the extra.`,
        `${SECRETS_PAGE} and set MEDIA_STORAGE_LIMIT_GB to ${R2_FREE_STORAGE_GB} or less, unless you mean to pay for more.`,
      ),
    ];
  }
  return [];
};

const checkBindings: ConfigurationCheck = (env) =>
  REQUIRED_BINDINGS.filter((name) => !env[name]).map((name) =>
    buildBlockingProblem("binding_missing", name, `The ${name} binding is missing, so Fanout can't run.`, `Restore the ${name} binding in wrangler.jsonc as in the repository's copy, and deploy again.`),
  );

/** Every check, in the order problems are listed. Add a check here for each new variable or binding. */
const CONFIGURATION_CHECKS: ConfigurationCheck[] = [checkBindings, checkAllowlist, checkEncryptionKey, checkKeyMatch, checkSignInApps, checkEmail, checkMediaStorageLimit];

/** Every configuration problem with this Env. */
export async function checkConfiguration(env: Env): Promise<ConfigurationProblem[]> {
  return (await Promise.all(CONFIGURATION_CHECKS.map((check) => check(env)))).flat();
}

/** Problems already logged by this isolate, so each one is logged once. */
const loggedProblems = new Set<string>();

/** Logs each problem with the `fanout config:` prefix. Without `isEveryRun`, only problems this isolate hasn't logged yet. */
export function logConfigurationProblems(problems: ConfigurationProblem[], { isEveryRun = false } = {}): void {
  for (const problem of problems) {
    const key = `${problem.code}\n${problem.variable}\n${problem.message}`;
    if (!isEveryRun && loggedProblems.has(key)) continue;
    loggedProblems.add(key);
    const log = problem.severity === "blocking" ? console.error : console.warn;
    log(`fanout config: ${problem.severity} ${problem.variable}: ${problem.message} ${problem.fix}`);
  }
}

/** Checks the configuration and logs what this isolate hasn't logged yet. */
export async function readConfigurationProblems(env: Env): Promise<ConfigurationProblem[]> {
  const problems = await checkConfiguration(env);
  logConfigurationProblems(problems);
  return problems;
}
