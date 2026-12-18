// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Connector contract suite (spec, seam 2). Every Connector's test file calls
 * `describeConnectorContract` with recorded network answers; a new Connector must pass it.
 */
import { createMemoryCallStore, createRunOnce } from "../scheduler/run-once";
import { describe, expect, it } from "vitest";
import type { AccountRecord, JsonObject } from "../../shared/domain";
import type { FieldValues } from "../../shared/connector-data";
import { toOptionsJsonSchema, type AnyConnector, type MediaHandle, type StepContext, type StepResult } from "../connector";
import { runStep } from "../scheduler/run-step";
import { createFakeNetwork, type FakeHandler, type FakeNetwork, matchesRoute } from "./fake-network";

/** Network answers, keyed "METHOD https://host/path". */
export type Routes = Record<string, FakeHandler>;

/** A Post to publish, and the network answers it needs. */
export interface ContractPost {
  text: string;
  media: MediaHandle[];
  options: JsonObject;
  routes: Routes;
}

/** What the suite needs to know about one Connector. */
export interface ConnectorContractInput {
  connector: AnyConnector;
  /** Saved Connector App values; {} when no app is needed. */
  app: FieldValues;
  /** A connected Account, as the database would hold it. */
  account: AccountRecord;
  /** Connecting: the form values (credentials) or the callback query (OAuth), and the network answers. */
  connect: { values?: FieldValues; callback?: Record<string, string>; routes: Routes };
  /** Renewing the login; required when the Connector has tokenRefresh. */
  refresh?: { routes: Routes };
  textPost: ContractPost;
  imagePost?: ContractPost;
  videoPost?: ContractPost & {
    /** A route of the upload that fails once with a 503 midway; publishing must still finish, once. */
    interruptedRoute: string;
  };
  /** The request that creates the post on the network: it must be sent exactly once per published post. */
  createPostRoute: string;
  /** What the network answers when the login is dead, for createPostRoute. */
  unauthorizedResponse: () => Response;
  /** What the network answers when it refuses the content itself, for createPostRoute. */
  rejectedResponse: () => Response;
}

/** The most Steps one attempt may take in these tests. */
const MAX_TEST_STEPS = 50;

function buildContext(fixture: ConnectorContractInput, network: FakeNetwork): StepContext {
  return {
    app: fixture.app,
    account: structuredClone(fixture.account),
    fetch: network.fetch,
    saveTokens: async () => {},
    runOnce: createRunOnce(createMemoryCallStore(), fixture.connector.name),
    now: () => Date.now(),
  };
}

/**
 * Runs Steps as the scheduler does: a wait hands its state to the next Step; an error ends the attempt.
 * A retryable error starts a new attempt from the state the last wait saved, as the scheduler's automatic retry does.
 */
async function publishUntilDone(
  connector: AnyConnector,
  ctx: StepContext,
  post: ContractPost,
  { maxAttempts = 1, shouldRepeatEachStep = false }: { maxAttempts?: number; shouldRepeatEachStep?: boolean } = {},
): Promise<StepResult[]> {
  const results: StepResult[] = [];
  let state: JsonObject = {};
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (let stepNumber = 1; stepNumber <= MAX_TEST_STEPS; stepNumber++) {
      const input = { text: post.text, media: post.media, options: post.options, state, stepNumber };
      // A crash after the network answered but before the answer was saved: the same Step runs again.
      if (shouldRepeatEachStep) await runStep(connector, ctx, input);
      const result = await runStep(connector, ctx, input);
      results.push(result);
      if (result.kind === "wait") {
        state = result.state;
        continue;
      }
      if (result.kind === "done" || !result.isRetryable) return results;
      break;
    }
  }
  return results;
}

function countRequests(network: FakeNetwork, route: string): number {
  return network.requests.filter((r) => matchesRoute(route, `${r.method} ${r.url.origin}${r.url.pathname}`)).length;
}

/** The checks every Connector must pass. */
export function describeConnectorContract(fixture: ConnectorContractInput): void {
  const { connector } = fixture;

  describe(`${connector.name} meets the Connector contract`, () => {
    it("describes itself completely: guide, limits and an options schema", () => {
      expect(connector.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(connector.guide.steps.length).toBeGreaterThan(0);
      expect(connector.guide.summary.length).toBeGreaterThan(10);
      expect(connector.content.maxChars).toBeGreaterThan(0);
      expect(connector.rateLimits.every((limit) => limit.limit > 0 && limit.windowMs > 0 && limit.source.startsWith("https://"))).toBe(true);
      expect(toOptionsJsonSchema(connector)).toMatchObject({ type: "object" });
    });

    it("connects at least one Account with a login", async () => {
      const network = createFakeNetwork(fixture.connect.routes);
      const accounts =
        connector.connect.kind === "credentials"
          ? await connector.connect.verifyCredentials({ values: fixture.connect.values ?? {}, fetch: network.fetch })
          : await connector.connect.exchangeCode({
              app: fixture.app,
              redirectUri: `https://yt-mcp.example.workers.dev/oauth/${connector.id}/callback`,
              code: fixture.connect.callback?.code ?? "code",
              codeVerifier: connector.connect.pkce === "none" ? null : "verifier",
              params: new URLSearchParams(fixture.connect.callback ?? { code: "code" }),
              fetch: network.fetch,
            });

      expect(accounts.length).toBeGreaterThan(0);
      for (const account of accounts) {
        expect(account.platformUserId).not.toBe("");
        expect(account.tokens.accessToken).not.toBe("");
      }
    });

    if (connector.tokenRefresh) {
      it("renews a login", async () => {
        expect(fixture.refresh, "a Connector with tokenRefresh needs a refresh fixture").toBeDefined();
        const network = createFakeNetwork(fixture.refresh?.routes ?? {});
        const tokens = await connector.tokenRefresh!.refreshTokens({ app: fixture.app, account: structuredClone(fixture.account), fetch: network.fetch });

        expect(tokens.accessToken).not.toBe("");
      });
    }

    it("publishes a text post, creating it exactly once", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      const results = await publishUntilDone(connector, buildContext(fixture, network), fixture.textPost);
      const last = results.at(-1);

      expect(last?.kind).toBe("done");
      if (last?.kind === "done") expect(last.platformPostId).not.toBe("");
      expect(countRequests(network, fixture.createPostRoute)).toBe(1);
    });

    if (fixture.imagePost) {
      const imagePost = fixture.imagePost;
      it("publishes a post with images, creating it exactly once", async () => {
        const network = createFakeNetwork(imagePost.routes);
        const results = await publishUntilDone(connector, buildContext(fixture, network), imagePost);

        expect(results.at(-1)?.kind).toBe("done");
        expect(countRequests(network, fixture.createPostRoute)).toBe(1);
      });
    }

    if (fixture.videoPost) {
      const videoPost = fixture.videoPost;
      it("publishes a video once, even when the upload is interrupted midway", async () => {
        const network = createFakeNetwork(videoPost.routes);
        const original = videoPost.routes[videoPost.interruptedRoute];
        expect(original, "interruptedRoute must be one of the video routes").toBeDefined();
        let hasFailed = false;
        network.on(videoPost.interruptedRoute, (request) => {
          if (hasFailed) return original!(request);
          hasFailed = true;
          return new Response("upstream unavailable", { status: 503 });
        });

        const results = await publishUntilDone(connector, buildContext(fixture, network), videoPost, { maxAttempts: 3 });

        expect(hasFailed).toBe(true);
        expect(results.at(-1)?.kind).toBe("done");
        expect(countRequests(network, fixture.createPostRoute)).toBe(1);
      });
    }

    it("is safe to repeat any Step after a crash: the post is still created exactly once", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      const results = await publishUntilDone(connector, buildContext(fixture, network), fixture.textPost, { shouldRepeatEachStep: true });

      expect(results.at(-1)?.kind).toBe("done");
      expect(countRequests(network, fixture.createPostRoute)).toBe(1);
    });

    it("reports refused content as final: no retry, no reconnect", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, fixture.rejectedResponse);
      const results = await publishUntilDone(connector, buildContext(fixture, network), fixture.textPost);

      expect(results.at(-1)).toMatchObject({ kind: "error", isRetryable: false, needsReconnect: false });
    });

    it("reports a rate limit as retryable, keeping the network's Retry-After", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, () => new Response(JSON.stringify({ error: "RateLimitExceeded" }), { status: 429, headers: { "retry-after": "120" } }));
      const results = await publishUntilDone(connector, buildContext(fixture, network), fixture.textPost);
      const last = results.at(-1);

      expect(last?.kind).toBe("error");
      if (last?.kind === "error") {
        expect(last.isRetryable).toBe(true);
        expect(last.retryAfterMs).toBe(120_000);
      }
    });

    it("reports a dead login as needing a reconnect", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, fixture.unauthorizedResponse);
      const results = await publishUntilDone(connector, buildContext(fixture, network), fixture.textPost);
      const last = results.at(-1);

      expect(last?.kind).toBe("error");
      if (last?.kind === "error") expect(last.needsReconnect).toBe(true);
    });
  });
}
