// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The license header check (scripts/license-header.mjs), CODING_STANDARDS section 8.
import { describe, expect, it } from "vitest";
import { findFilesMissingHeader } from "./license-header.mjs";

const TS_HEADER = "// SPDX-License-Identifier: AGPL-3.0-only\n// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>\n";

/** Reads from an in-memory file map, as the real check reads from disk. */
function check(files: Record<string, string>): string[] {
  return findFilesMissingHeader(Object.keys(files), (path: string) => files[path] ?? "");
}

describe("findFilesMissingHeader", () => {
  it("passes source files that start with the header in their own comment syntax", () => {
    expect(
      check({
        "worker/index.ts": `${TS_HEADER}\nexport {};\n`,
        "web/app.tsx": `${TS_HEADER}export {};\n`,
        "scripts/setup.mjs": `#!/usr/bin/env node\n${TS_HEADER}`,
        "web/styles.css": "/* SPDX-License-Identifier: AGPL-3.0-only */\n/* Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com> */\n",
        "migrations/0001_initial.sql": "-- SPDX-License-Identifier: AGPL-3.0-only\n-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>\n",
      }),
    ).toEqual([]);
  });

  it("lists every source file without the header", () => {
    expect(
      check({
        "worker/a.ts": "export {};\n",
        "web/b.css": "body {}\n",
        "migrations/0002_x.sql": "CREATE TABLE x (id TEXT);\n",
        "worker/c.ts": `export {};\n${TS_HEADER}`,
      }),
    ).toEqual(["worker/a.ts", "web/b.css", "migrations/0002_x.sql", "worker/c.ts"]);
  });

  it("accepts the year a file was first written", () => {
    expect(check({ "worker/old.ts": TS_HEADER.replace("2026", "2027") })).toEqual([]);
  });

  it("skips files that aren't source: JSON, Markdown, lock files and anything in node_modules or dist", () => {
    expect(
      check({
        "package.json": "{}",
        "README.md": "# yt-mcp",
        "package-lock.json": "{}",
        "node_modules/x/index.js": "x",
        "dist/assets/index.js": "x",
        "web/public/favicon.svg": "<svg/>",
      }),
    ).toEqual([]);
  });
});
