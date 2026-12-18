#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Guided setup from a terminal: deploys the Worker (wrangler creates the database, bucket and KV
// namespace), then saves the two secrets. Safe to run again: an existing ENCRYPTION_KEY is never
// replaced, and an empty answer keeps the current allowlist.
// Usage: npm run setup
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { buildCommand, generateKey, parseEmailList, parseSecretNames, planSecrets } from "./setup-lib.mjs";

/**
 * Runs npm or npx. `input` goes to stdin: secrets are passed this way, never as arguments.
 * @param {string} bin
 * @param {string[]} args
 * @param {{ input?: string; shouldCapture?: boolean }} [options]
 */
function run(bin, args, { input, shouldCapture = false } = {}) {
  const spawned = buildCommand(bin, args);
  const result = spawnSync(spawned.file, spawned.args, {
    shell: spawned.shell,
    encoding: "utf8",
    input,
    stdio: [input !== undefined ? "pipe" : "inherit", shouldCapture ? "pipe" : "inherit", shouldCapture ? "pipe" : "inherit"],
  });
  if (result.error) console.error(`Couldn't start ${bin}: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * Runs wrangler.
 * @param {string[]} args
 * @param {{ input?: string; shouldCapture?: boolean }} [options]
 */
function runWrangler(args, options) {
  return run("npx", ["wrangler", ...args], options);
}

/**
 * Runs npm or npx and stops the setup if it fails; its own output has already said why.
 * @param {string} bin
 * @param {string[]} args
 * @param {{ input?: string }} [options]
 */
function runOrExit(bin, args, options) {
  if (run(bin, args, options).status !== 0) process.exit(1);
}

/**
 * Prints a numbered stage heading.
 * @param {number} n
 * @param {string} text
 */
function printStage(n, text) {
  console.log(`\n\x1b[32m${n}.\x1b[0m ${text}`);
}

async function main() {
  console.log("Fanout: setup\n");

  printStage(1, "Checking you're logged in to Cloudflare");
  const login = runWrangler(["whoami"], { shouldCapture: true });
  if (login.status !== 0 || /not authenticated/i.test(login.stdout + login.stderr)) {
    console.log("Opening the Cloudflare login…");
    runOrExit("npx", ["wrangler", "login"]);
  }

  printStage(2, "Who may sign in? Type email addresses separated by commas. Leave empty to keep the current list.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const typed = (await prompt.question("Allowed emails: ")).trim();
  prompt.close();
  const parsedEmails = parseEmailList(typed);
  if (!parsedEmails.ok) {
    console.error(`"${parsedEmails.invalid}" isn't an email address. Run \`npm run setup\` again.`);
    process.exit(1);
  }

  printStage(3, "Building and deploying (creates the D1 database `fanout`, the R2 bucket `fanout-media` and a KV namespace)");
  runOrExit("npm", ["run", "build"]);
  const deployed = runWrangler(["deploy"], { shouldCapture: true });
  process.stdout.write(deployed.stdout);
  process.stderr.write(deployed.stderr);
  if (deployed.status !== 0) {
    if (/R2|10042/i.test(deployed.stdout + deployed.stderr)) {
      console.error(
        "\nR2 isn't enabled on this account yet. Open dash.cloudflare.com › R2 and enable it (it's $0 on the free tier, though Cloudflare asks for a card), then run `npm run setup` again.",
      );
    }
    process.exit(1);
  }
  const url = (deployed.stdout.match(/https:\/\/[^\s]+\.workers\.dev/) ?? [])[0];

  printStage(4, "Saving secrets");
  const listed = runWrangler(["secret", "list", "--format", "json"], { shouldCapture: true });
  const plan = planSecrets({
    existingSecretNames: listed.status === 0 ? parseSecretNames(listed.stdout) : null,
    typedEmails: parsedEmails.value,
  });
  if (!plan.ok) {
    if (plan.reason === "emails_needed") {
      console.error("\nThis is a first setup, so at least one email address is needed. Run `npm run setup` again.");
    } else {
      process.stderr.write(listed.stderr);
      console.error(
        "\nCouldn't read the Worker's current secrets, so none were changed (replacing an existing ENCRYPTION_KEY would disconnect every account). Run `npm run setup` again.",
      );
    }
    process.exit(1);
  }
  if (plan.allowedEmails === "typed") {
    runOrExit("npx", ["wrangler", "secret", "put", "ALLOWED_EMAILS"], { input: parsedEmails.value });
  } else {
    console.log("Keeping your current allowed emails.");
  }
  if (plan.encryptionKey === "generate") {
    runOrExit("npx", ["wrangler", "secret", "put", "ENCRYPTION_KEY"], { input: generateKey() });
  } else {
    console.log("Keeping your existing ENCRYPTION_KEY (replacing it would disconnect every account).");
  }

  console.log(`\n\x1b[32mDone.\x1b[0m Open ${url ?? "your workers.dev URL"} to finish setting up sign-in.`);
  console.log("Update later with: git pull && npm install && npm run deploy");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
