// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Renewing logins in the background, once at a time, and warning before ones that can't renew expire
// (spec "Scheduling, retries and budgets" cron, stories 36–37; seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, Page, PostDetail } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import worker from "../index";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { answerRenewingNetwork, renewingProvider, REVOKED_NAME_PREFIX, type RenewingNetwork } from "../testing/renewing-provider";

vi.mock("../providers/registry", async (importOriginal) => {
  const original = await importOriginal<typeof import("../providers/registry")>();
  const { renewingProvider: provider } = await import("../testing/renewing-provider");
  const providers = [...original.PROVIDERS, provider];
  return { ...original, PROVIDERS: providers, findProvider: (id: string) => providers.find((p) => p.id === id) ?? null };
});

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

let world: PostingHarness;
let renewing: RenewingNetwork;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  renewing = answerRenewingNetwork(world.network);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function connect(name: string, canRenew = true): Promise<AccountSummary> {
  const { body } = await world.call<{ accounts: AccountSummary[] }>("POST", `/api/providers/${renewingProvider.id}/connect`, { values: { name, canRenew: canRenew ? "yes" : "no" } });
  return body.accounts[0]!;
}

/** Runs the cron, signing in again so the test can look afterwards however far the clock moved. */
async function runCron(): Promise<void> {
  await world.signInAgain();
  await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() } as unknown as ScheduledController, world.env);
}

async function listNotifications(): Promise<Notification[]> {
  return (await world.call<Page<Notification>>("GET", "/api/notifications")).body.items;
}

describe("renewing in the background", () => {
  it("renews a login inside its refresh window with no post due, and not before", async () => {
    await connect("ana");

    vi.setSystemTime(Date.now() + 45 * MINUTE_MS);
    await runCron();
    const early = renewing.renewals.length;
    vi.setSystemTime(Date.now() + 10 * MINUTE_MS);
    await runCron();
    await runCron();

    expect(early).toBe(0);
    expect(renewing.renewals).toEqual(["refresh-ana"]);
  });

  it("renews once when several runs want it at the same moment", async () => {
    await connect("ana");
    vi.setSystemTime(Date.now() + 55 * MINUTE_MS);

    await Promise.all([runCron(), runCron(), runCron()]);

    expect(renewing.renewals).toEqual(["refresh-ana"]);
  });

  it("renews before publishing with an expired login, and publishes with the new one", async () => {
    await connect("ana");
    vi.setSystemTime(Date.now() + 2 * 60 * MINUTE_MS);
    const account = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body[0]!;

    const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "hello", accountIds: [account.id], schedule: { kind: "now" } });
    await world.env.DELIVERY.runAlarms();

    expect((await world.readPost(body.post.id)).post.status).toBe("published");
    expect(renewing.posts).toEqual([{ text: "hello", token: "access-ana-1" }]);
  });

  it("asks for a reconnect when the network refuses the renewal, and says so once", async () => {
    await connect(`${REVOKED_NAME_PREFIX}-bo`);
    vi.setSystemTime(Date.now() + 55 * MINUTE_MS);

    await runCron();
    vi.setSystemTime(Date.now() + 15 * MINUTE_MS);
    await runCron();
    const accounts = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body;

    expect(accounts[0]?.status).toBe("needs_reconnect");
    expect(await listNotifications()).toEqual([expect.objectContaining({ kind: "account_needs_reconnect", accountId: accounts[0]?.id })]);
  });
});

describe("logins that can't renew", () => {
  it("knows when they stop working", async () => {
    const account = await connect("li", false);

    expect(account.reconnectInDays).toBe(60);
  });

  it("warns once, seven days before, then asks for a reconnect when it has expired", async () => {
    await connect("li", false);

    vi.setSystemTime(Date.now() + 52 * DAY_MS);
    await runCron();
    const beforeWindow = await listNotifications();
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await runCron();
    await runCron();
    const warned = await listNotifications();
    vi.setSystemTime(Date.now() + 7 * DAY_MS);
    await runCron();
    const accounts = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body;

    expect(beforeWindow).toEqual([]);
    expect(warned).toEqual([expect.objectContaining({ kind: "login_expiring", message: expect.stringContaining("6 days") })]);
    expect(accounts[0]?.status).toBe("needs_reconnect");
    expect(renewing.renewals).toEqual([]);
  });

  it("clears the reconnect request when the account is connected again", async () => {
    await connect("li", false);
    vi.setSystemTime(Date.now() + 61 * DAY_MS);
    await runCron();

    const reconnected = await connect("li", false);

    expect(reconnected).toMatchObject({ status: "active", reconnectInDays: 60 });
  });
});
