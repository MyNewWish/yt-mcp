// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Optional Notification emails through the Worker (seam 1): off without configuration, batched over 10
// minutes by the cron, and a Settings test email that explains what Cloudflare refused.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, Page, PostDetail, Settings } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import worker from "../index";
import { answerBluesky } from "../testing/fake-bluesky";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;

/** A fake Email Service binding that records what it was asked to send. */
function createFakeEmail() {
  const sent: { from: string; to: string[]; subject: string; text?: string; html?: string }[] = [];
  let failure: Error | null = null;
  return {
    sent,
    failNext(error: Error) {
      failure = error;
    },
    binding: {
      async send(message: { from: string; to: string[]; subject: string; text?: string; html?: string }) {
        if (failure) {
          const error = failure;
          failure = null;
          throw error;
        }
        sent.push(message);
        return { messageId: `msg-${sent.length}` };
      },
    } as unknown as SendEmail,
  };
}

let world: PostingHarness;
let ana: AccountSummary;
let email: ReturnType<typeof createFakeEmail>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
  // Every post is refused: a final failure, raised at once.
  answerBluesky(world.network, { onCreate: async () => Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 }) });
  email = createFakeEmail();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function turnEmailOn(): void {
  world.env.EMAIL = email.binding;
  world.env.EMAIL_FROM = "alerts@ryeandco.pt";
  world.env.NOTIFY_EMAILS = "ana@example.com, ops@ryeandco.pt";
}

async function failPost(text: string): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text, accountIds: [ana.id], schedule: { kind: "now" } });
  await world.env.DELIVERY.runAlarms();
  return body;
}

async function runCronAfter(ms: number): Promise<void> {
  vi.setSystemTime(Date.now() + ms);
  await world.signInAgain();
  await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() } as unknown as ScheduledController, world.env);
}

describe("without email configured", () => {
  it("keeps Notifications in the dashboard, sends nothing and reports no error", async () => {
    await failPost("Rye is back");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    await runCronAfter(15 * MINUTE_MS);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    const settings = (await world.call<Settings>("GET", "/api/settings")).body;
    const test = await world.call<ApiError>("POST", "/api/settings/test-email");
    const notifications = (await world.call<Page<Notification>>("GET", "/api/notifications")).body.items;

    expect(settings.email).toMatchObject({ isConfigured: false, from: null });
    expect(test.status).toBe(409);
    expect(notifications).toEqual([expect.objectContaining({ kind: "delivery_failed", emailedAt: null })]);
  });
});

describe("with email configured", () => {
  beforeEach(turnEmailOn);

  it("waits 10 minutes, then sends every Notification from that window in one email", async () => {
    const first = await failPost("Rye is back this Saturday");
    await runCronAfter(4 * MINUTE_MS);
    const early = email.sent.length;
    await failPost("Sourdough class on Sunday");

    await runCronAfter(7 * MINUTE_MS);
    await runCronAfter(15 * MINUTE_MS);

    expect(early).toBe(0);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]).toMatchObject({ from: "alerts@ryeandco.pt", to: ["ana@example.com", "ops@ryeandco.pt"], subject: "Fanout: 2 Notifications" });
    expect(email.sent[0]?.text).toContain("Rye is back this Saturday");
    expect(email.sent[0]?.text).toContain("Sourdough class on Sunday");
    expect(email.sent[0]?.text).toContain("ana.bsky.social");
    expect(email.sent[0]?.text).toContain("What to do: Check the post, then press Try again.");
    expect(email.sent[0]?.text).toContain(`/posts/${first.post.id}`);
  });

  it("escapes the post's text in the HTML", async () => {
    await failPost("<script>alert(1)</script> rye");

    await runCronAfter(11 * MINUTE_MS);

    expect(email.sent[0]?.html).toContain("&#60;script&#62;");
    expect(email.sent[0]?.html).not.toContain("<script>");
  });

  it("tries again on the next run when sending fails", async () => {
    await failPost("Rye is back");
    email.failNext(Object.assign(new Error("Temporarily unavailable"), { code: "E_INTERNAL" }));

    await runCronAfter(11 * MINUTE_MS);
    const afterFailure = email.sent.length;
    await runCronAfter(15 * MINUTE_MS);

    expect(afterFailure).toBe(0);
    expect(email.sent).toHaveLength(1);
  });

  it("sends a test email from Settings, and explains a refused recipient", async () => {
    const sent = await world.call<{ sentTo: string[] }>("POST", "/api/settings/test-email");
    email.failNext(Object.assign(new Error("recipient not verified"), { code: "E_RECIPIENT_NOT_ALLOWED" }));
    const refused = await world.call<ApiError>("POST", "/api/settings/test-email");

    expect(sent.body.sentTo).toEqual(["ana@example.com", "ops@ryeandco.pt"]);
    expect(email.sent[0]?.subject).toBe("Fanout: test email");
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain("verify each address");
  });
});
