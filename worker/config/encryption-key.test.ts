// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The encryption key through the app (seam 1): without ENCRYPTION_KEY yt-mcp makes one on first
// start, keeps it in the database and uses it everywhere, uploads included; a key in the environment wins.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChannelSummary, SetupState } from "../../shared/api";
import { ORIGIN } from "../testing/api-client";
import { prepareDataFolder } from "../node/node-app";
import { fetchApp } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

let world: PostingHarness;

beforeEach(async () => {
  world = await createPostingHarness();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A restart with no ENCRYPTION_KEY in the environment. */
async function restartWithout(): Promise<void> {
  delete (world.env as { ENCRYPTION_KEY?: string }).ENCRYPTION_KEY;
  await prepareDataFolder(world.env, ORIGIN);
}

function readStoredKeys(): unknown[] {
  return world.env.DB.sqlite.prepare("SELECT value FROM settings WHERE key = 'encryption_key'").all();
}

async function readSetup(): Promise<SetupState> {
  return (await (await fetchApp(new Request(`${ORIGIN}/api/setup`), world.env)).json()) as SetupState;
}

it("makes a key on first start and keeps using it after a restart, uploads included", async () => {
  await restartWithout();
  const [channel] = (await world.connectYouTube()) as [ChannelSummary];
  const storedAfterConnect = readStoredKeys();

  await restartWithout();
  const { post } = await world.postVideo(channel);
  await world.env.UPLOADS.run();

  expect(storedAfterConnect).toHaveLength(1);
  expect(readStoredKeys()).toEqual(storedAfterConnect);
  expect((await world.readPost(post.id)).post.status).toBe("done");
  expect((await readSetup()).configurationProblems).toEqual([]);
});

it("uses the environment's key when set, and reports a later change as a key mismatch", async () => {
  await world.connectYouTube();

  world.env.ENCRYPTION_KEY = "a-different-encryption-key-of-32-chars";
  const setup = await readSetup();

  expect(readStoredKeys()).toEqual([]);
  expect(setup.configurationProblems.map((p) => p.code)).toContain("key_mismatch");
});

it("reports a key mismatch when the environment's key is removed after data was saved with it", async () => {
  await world.connectYouTube();

  await restartWithout();
  const setup = await readSetup();

  expect(setup.configurationProblems.map((p) => p.code)).toContain("key_mismatch");
});
