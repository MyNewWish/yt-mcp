// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { toHeadersFile } from "./worker/http/security-headers";

/** Writes the static assets' `_headers` file from the Worker's SECURITY_HEADERS, so both stay the same. */
function writeSecurityHeadersFile(): Plugin {
  return {
    name: "security-headers-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: toHeadersFile() });
    },
  };
}

/** Where `wrangler dev` serves the Worker while `vite` serves the dashboard. */
const WORKER_URL = "http://localhost:8787";

/** Builds web/ into dist/, the Worker's static assets. */
export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss(), writeSecurityHeadersFile()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "/api": WORKER_URL } },
});
