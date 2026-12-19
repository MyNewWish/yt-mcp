// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

/** Loads `.sql` files as text, as wrangler's Text rule does in the real bundle. */
function loadSqlAsText(): Plugin {
  return {
    name: "sql-as-text",
    transform(code, id) {
      return id.endsWith(".sql") ? { code: `export default ${JSON.stringify(code)};`, map: null } : null;
    },
  };
}

// Tests sit next to the code they cover: *.test.ts run, *.test-d.ts are type tests.
export default defineConfig({
  plugins: [loadSqlAsText()],
  resolve: {
    // The Workers runtime module, replaced by a stand-in outside the runtime.
    alias: { "cloudflare:workers": fileURLToPath(new URL("./worker/testing/cloudflare-workers.ts", import.meta.url)) },
  },
  test: {
    include: ["{worker,shared,web,scripts}/**/*.test.ts"],
    typecheck: { include: ["{worker,shared,web}/**/*.test-d.ts"], tsconfig: "./tsconfig.json" },
    environment: "node",
    globalSetup: ["./worker/testing/global-setup.ts"],
    // Libraries that import "cloudflare:workers" are bundled so the alias above applies to them.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
