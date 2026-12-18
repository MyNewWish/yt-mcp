// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Renewing logins in the background, once at a time, and warning before ones that can't renew expire
// (spec "Scheduling, retries and budgets" cron, stories 36–37; seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, Page } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { answerRenewingNetwork, renewingConnector, REVOKED_NAME_PREFIX, type RenewingNetwork } from "../testing/renewing-connector";
import { runUpkeep } from "../testing/run-upkeep";

vi.mock("../connectors/registry", async (importOriginal) => {
  const original = await importOriginal<typeof import("../connectors/registry")>();
  const { renewingConnector: connector } = await import("../testing/renewing-connector");
  const connectors = [...original.CONNECTORS, connector];
  return { ...original, CONNECTORS: connectors, findConnector: (id: string) => connectors.find((p) => p.id === id) ?? null };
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

async function connect(name: string, canRenew = true): Promise<ChannelSummary> {
  const { body } = await world.call<{ channels: ChannelSummary[] }>("POST", `/api/connectors/${renewingConnector.id}/connect`, { values: { name, canRenew: canRenew ? "yes" : "no" } });
  return body.channels[0]!;
}

/** Runs the cron. */
async function runCron(): Promise<void> {
  await runUpkeep(world.env);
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

  it("renews before uploading with an expired login, and uploads with the new one", async () => {
    const [channel] = await world.connectYouTube();
    vi.setSystemTime(Date.now() + 2 * 60 * MINUTE_MS);

    const { post } = await world.postVideo(channel!);
    await world.env.POST.runAlarms();
    const tokens = world.network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_START_UPLOAD).map((r) => r.headers.get("authorization"));

    expect((await world.readPost(post.id)).post.status).toBe("done");
    expect(tokens).toEqual(["Bearer ya29.renewed"]);
  });

  it("asks for a reconnect when the network refuses the renewal, and says so once", async () => {
    await connect(`${REVOKED_NAME_PREFIX}-bo`);
    vi.setSystemTime(Date.now() + 55 * MINUTE_MS);

    await runCron();
    vi.setSystemTime(Date.now() + 15 * MINUTE_MS);
    await runCron();
    const channels = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;

    expect(channels[0]?.status).toBe("needs_reconnect");
    expect(await listNotifications()).toEqual([expect.objectContaining({ kind: "channel_needs_reconnect", message: expect.stringContaining(channels[0]!.label) })]);
  });
});

describe("logins that can't renew", () => {
  it("knows when they stop working", async () => {
    const channel = await connect("li", false);

    expect(channel.reconnectInDays).toBe(60);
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
    const channels = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;

    expect(beforeWindow).toEqual([]);
    expect(warned).toEqual([expect.objectContaining({ kind: "login_expiring", message: expect.stringContaining("6 days") })]);
    expect(channels[0]?.status).toBe("needs_reconnect");
    expect(renewing.renewals).toEqual([]);
  });

  it("clears the reconnect request when the channel is connected again", async () => {
    await connect("li", false);
    vi.setSystemTime(Date.now() + 61 * DAY_MS);
    await runCron();

    const reconnected = await connect("li", false);

    expect(reconnected).toMatchObject({ status: "active", reconnectInDays: 60 });
  });
});
