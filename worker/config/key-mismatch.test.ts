// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// A changed ENCRYPTION_KEY through the Worker (seam 1): the setup page, the API, a due Delivery and
// one Notification all say the key no longer matches, and restoring the key clears it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, Page, SetupState } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import { encryptJson } from "../crypto";
import worker from "../index";
import { createFakeContext } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN } from "../testing/sign-in";
import { runUpkeep } from "../testing/run-upkeep";

const MINUTE_MS = 60_000;
const OTHER_KEY = "a-different-encryption-key-of-32-chars";

let world: PostingHarness;
let originalKey: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  world = await createPostingHarness();
  originalKey = world.env.ENCRYPTION_KEY;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function readSetup(): Promise<SetupState> {
  const response = await worker.fetch(new Request(`${ORIGIN}/api/setup`), world.env, createFakeContext());
  return (await response.json()) as SetupState;
}

async function listNotifications(): Promise<Notification[]> {
  return (await world.call<Page<Notification>>("GET", "/api/notifications")).body.items;
}

/** Runs every alarm due up to `at`, moving the clock with them. */
async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

/** Saves an Account the way v0.1.0 did, before yt-mcp stored a key check. */
async function seedAccountFromOlderVersion(id: string, key: string): Promise<void> {
  await readSetup(); // migrates the database
  world.env.DB.sqlite
    .prepare(
      `INSERT INTO accounts (id, provider_id, platform_user_id, label, status, tokens_encrypted, meta, created_at)
       VALUES (?, 'youtube', ?, 'old', 'active', ?, '{}', 0)`,
    )
    .run(id, `UC_${id}`, await encryptJson(key, { accessToken: "t" }));
}

describe("a changed ENCRYPTION_KEY", () => {
  let account: AccountSummary;

  beforeEach(async () => {
    [account] = (await world.connectYouTube()) as [AccountSummary];
  });

  it("is a blocking problem on the setup page that says how to put the old key back", async () => {
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    const setup = await readSetup();

    expect(setup.isSignInConfigured).toBe(false);
    expect(setup.configurationProblems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "blocking" })]);
    expect(setup.configurationProblems[0]?.fix).toMatch(/previous ENCRYPTION_KEY back/);
    expect(setup.needsEncryptionKey).toBe(false);
    expect(JSON.stringify(setup)).not.toContain(OTHER_KEY);
  });

  it("makes the API answer with the key-mismatch error, not a generic one", async () => {
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    const { status, body } = await world.call<ApiError>("GET", "/api/connectors/youtube");

    expect(status).toBe(503);
    expect(body.error.code).toBe("key_mismatch");
    expect(body.error.message).toMatch(/ENCRYPTION_KEY/);
  });

  it("fails a due Delivery with that reason and raises exactly one Notification", async () => {
    const at = Date.now() + 10 * MINUTE_MS;
    const { body: created } = await world.postVideo([account], { schedule: { kind: "at", at } });
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    await readSetup();
    await world.call("GET", "/api/connectors/youtube");
    await advanceTo(at + MINUTE_MS);
    await readSetup();
    world.env.ENCRYPTION_KEY = originalKey;
    const detail = await world.readPost(created.post.id);

    expect(detail.deliveries[0]).toMatchObject({ status: "failed", error: expect.objectContaining({ message: expect.stringMatching(/ENCRYPTION_KEY/) }) });
    expect(await listNotifications()).toEqual([expect.objectContaining({ kind: "key_mismatch", deliveryId: null })]);
    expect(world.youtube.videos).toHaveLength(0);
  });

  it("is logged on every cron run", async () => {
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    await runUpkeep(world.env);

    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/^yt-mcp config: blocking ENCRYPTION_KEY: .*doesn't match/));
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining(OTHER_KEY));
  });

  it("clears once the key is restored", async () => {
    world.env.ENCRYPTION_KEY = OTHER_KEY;
    await readSetup();
    world.env.ENCRYPTION_KEY = originalKey;

    const setup = await readSetup();
    const connector = await world.call("GET", "/api/connectors/youtube");

    expect(setup).toMatchObject({ isSignInConfigured: true, configurationProblems: [] });
    expect(connector.status).toBe(200);
  });

  it("raises a new Notification if the key stops matching again after being restored", async () => {
    world.env.ENCRYPTION_KEY = OTHER_KEY;
    await readSetup();
    world.env.ENCRYPTION_KEY = originalKey;
    await readSetup();
    vi.setSystemTime(Date.now() + MINUTE_MS);
    world.env.ENCRYPTION_KEY = OTHER_KEY;
    await readSetup();
    world.env.ENCRYPTION_KEY = originalKey;

    expect(await listNotifications()).toHaveLength(2);
  });
});

describe("an instance upgraded from v0.1.0", () => {
  it("reports a mismatch when its saved data doesn't decrypt", async () => {
    await seedAccountFromOlderVersion("acc_old", originalKey);
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    const setup = await readSetup();

    expect(setup.configurationProblems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "blocking" })]);
  });

  it("stores the key check the first time its saved data decrypts", async () => {
    await seedAccountFromOlderVersion("acc_old", originalKey);
    await readSetup();
    // Data saved under another key would decrypt with it; the stored check still tells the keys apart.
    await seedAccountFromOlderVersion("acc_other", OTHER_KEY);
    world.env.DB.sqlite.prepare("DELETE FROM accounts WHERE id = 'acc_old'").run();
    world.env.ENCRYPTION_KEY = OTHER_KEY;

    const setup = await readSetup();

    expect(setup.configurationProblems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "blocking" })]);
  });
});
