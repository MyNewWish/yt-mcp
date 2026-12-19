// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** One folder for every test data folder of a run, removed when the run ends (see vitest.config.ts). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    testRoot: string;
  }
}

export default function setup(project: TestProject) {
  const testRoot = mkdtempSync(join(tmpdir(), "yt-mcp-test-"));
  project.provide("testRoot", testRoot);
  return () => rmSync(testRoot, { recursive: true, force: true });
}
