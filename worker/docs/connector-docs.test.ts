// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The committed Connector docs must equal what the guide data generates, so docs and wizard never
// disagree. `npm run docs` rewrites them.
import { describe, expect, it } from "vitest";
import { CONNECTORS } from "../connectors/registry";
import { renderConnectorDoc, renderConnectorIndex } from "./connector-docs";

// Vitest runs in Node from the repo root; the Worker's types don't include Node's, so load fs untyped.
const fs = (await import("node:fs/promises" as string)) as {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
};
const DIR = "docs/connectors/";
const pages = [
  { file: "README.md", content: renderConnectorIndex(CONNECTORS) },
  ...CONNECTORS.map((connector) => ({ file: `${connector.id}.md`, content: renderConnectorDoc(connector) })),
];

describe("generated Connector docs", () => {
  it.each(pages)("docs/connectors/$file is up to date (run `npm run docs` if not)", async ({ file, content }) => {
    if (process.env.UPDATE_DOCS) await fs.writeFile(DIR + file, content);
    expect(await fs.readFile(DIR + file, "utf8")).toBe(content);
  });

  it("puts the wizard's copy values in the steps", () => {
    const youtube = renderConnectorDoc(CONNECTORS.find((p) => p.id === "youtube")!);
    expect(youtube).toContain("https://<your-yt-mcp>/oauth/youtube/callback");
  });
});
