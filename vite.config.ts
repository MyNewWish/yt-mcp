// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Where `npm run dev` serves the app while `vite` serves the dashboard. */
const SERVER_URL = "http://localhost:8787";

/** Builds web/ into dist/, the dashboard the server serves. */
export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../dist", emptyOutDir: true },
  // The server's own paths, as the Node app sends them to the app before any static file.
  server: { proxy: { "^/(api|auth|media|oauth|mcp|\\.well-known)(/|$)|^/authorize$": SERVER_URL } },
});
