// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The committed Provider docs must equal what the guide data generates, so docs and wizard never
// disagree. `npm run docs` rewrites them.
import { describe, expect, it } from "vitest";
import { PROVIDERS } from "../providers/registry";
import { renderProviderDoc, renderProviderIndex } from "./provider-docs";

// Vitest runs in Node from the repo root; the Worker's types don't include Node's, so load fs untyped.
const fs = (await import("node:fs/promises" as string)) as {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
};
const DIR = "docs/providers/";
const pages = [
  { file: "README.md", content: renderProviderIndex(PROVIDERS) },
  ...PROVIDERS.map((provider) => ({ file: `${provider.id}.md`, content: renderProviderDoc(provider) })),
];

describe("generated Provider docs", () => {
  it.each(pages)("docs/providers/$file is up to date (run `npm run docs` if not)", async ({ file, content }) => {
    if (process.env.UPDATE_DOCS) await fs.writeFile(DIR + file, content);
    expect(await fs.readFile(DIR + file, "utf8")).toBe(content);
  });

  it("puts the wizard's copy values in the steps", () => {
    const youtube = renderProviderDoc(PROVIDERS.find((p) => p.id === "youtube")!);
    expect(youtube).toContain("https://<your-fanout>/oauth/youtube/callback");
  });
});
