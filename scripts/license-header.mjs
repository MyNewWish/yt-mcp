#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Fails when a source file lacks the license header (CODING_STANDARDS section 8).
// Usage: npm run lint
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** File types that must carry the header. */
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".css", ".sql"];
/** Folders whose files are not ours or are generated. */
const SKIPPED_FOLDERS = ["node_modules/", "dist/", ".out/", ".wrangler/"];
const SPDX_LINE = /SPDX-License-Identifier: AGPL-3\.0-only/;
const COPYRIGHT_LINE = /Copyright \(c\) \d{4} MyNewWish LLC <https:\/\/mynewwish\.com>/;

/**
 * Whether a path is a source file the rule covers.
 * @param {string} path
 */
function isSourceFile(path) {
  if (SKIPPED_FOLDERS.some((folder) => path.startsWith(folder) || path.includes(`/${folder}`))) return false;
  return SOURCE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

/**
 * Whether a file starts with the header: its first two lines, after an optional shebang.
 * @param {string} text
 */
function hasHeader(text) {
  const lines = text.split("\n");
  const [first = "", second = ""] = lines[0]?.startsWith("#!") ? lines.slice(1) : lines;
  return SPDX_LINE.test(first) && COPYRIGHT_LINE.test(second);
}

/**
 * The source files among `paths` that don't start with the license header.
 * @param {string[]} paths
 * @param {(path: string) => string} readText
 * @returns {string[]}
 */
export function findFilesMissingHeader(paths, readText) {
  return paths.filter((path) => isSourceFile(path) && !hasHeader(readText(path)));
}

function main() {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
  const missing = findFilesMissingHeader(
    listed.split("\n").filter(Boolean),
    (path) => readFileSync(path, "utf8"),
  );
  if (missing.length === 0) return;
  console.error("These files lack the license header (CODING_STANDARDS.md section 8):");
  for (const path of missing) console.error(`  ${path}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
