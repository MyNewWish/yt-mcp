// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Writes the Docker runtime's wrangler.json next to the bundled Worker (`wrangler deploy --dry-run --outdir`):
 * the same bindings and vars as wrangler.jsonc, but the Worker is already bundled and the dashboard already built,
 * so the runtime image needs only wrangler, not the build tools.
 * Usage: node scripts/runtime-config.mjs <outdir> <assets dir, relative to outdir>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [outdir, assetsDir] = process.argv.slice(2);
if (!outdir || !assetsDir) throw new Error("Usage: node scripts/runtime-config.mjs <outdir> <assets dir>");

// wrangler.jsonc has only whole-line comments, so dropping them leaves JSON.
const source = readFileSync("wrangler.jsonc", "utf8")
  .split("\n")
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n");
const { $schema: _, build: __, main: ___, ...config } = JSON.parse(source);

const runtime = {
  ...config,
  main: "index.js",
  no_bundle: true,
  // The migration .sql files the bundle imports sit next to it as Text modules.
  find_additional_modules: true,
  rules: [{ type: "Text", globs: ["**/*.sql"], fallthrough: false }],
  assets: { ...config.assets, directory: assetsDir },
};
writeFileSync(join(outdir, "wrangler.json"), JSON.stringify(runtime, null, 2));
