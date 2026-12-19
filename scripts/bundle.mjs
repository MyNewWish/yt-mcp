#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Bundles the server and every package it uses into build/server.mjs, one ESM file that runs on Node 24
// with no node_modules beside it. It serves the dashboard from ../dist, so a copy keeps the two side by
// side: <root>/build/server.mjs and <root>/dist/. Usage: npm run bundle (after npm run build).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const standIn = fileURLToPath(new URL("../worker/node/cloudflare-workers.ts", import.meta.url));

await build({
  entryPoints: [fileURLToPath(new URL("../worker/server.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("../build/server.mjs", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Migration files are bundled as text.
  loader: { ".sql": "text" },
  plugins: [
    {
      // workers-oauth-provider imports the Workers runtime module; the local stand-in replaces it.
      name: "cloudflare-workers-stand-in",
      setup(bundler) {
        bundler.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: standIn }));
      },
    },
  ],
  // Bundled CommonJS packages still call require and read __dirname, which an ES module lacks.
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'import { fileURLToPath as __fileURLToPath } from "node:url";',
      'import { dirname as __dirnameOf } from "node:path";',
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __dirnameOf(__filename);",
    ].join("\n"),
  },
  legalComments: "eof",
  logLevel: "warning",
});
