// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Connector contract suite (spec, seam 2). Every Connector's test file calls
 * `describeConnectorContract` with recorded network answers; a new Connector must pass it.
 */
import { describe, expect, it } from "vitest";
import type { ChannelRecord, JsonObject } from "../../shared/domain";
import type { FieldValues } from "../../shared/connector-data";
import { ConnectorError, toOptionsJsonSchema, type AnyConnector, type ConnectorContext, type MediaHandle, type Published } from "../connector";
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
  /** A connected Channel, as the database would hold it. */
  channel: ChannelRecord;
  /** Connecting: the form values (credentials) or the callback query (OAuth), and the network answers. */
  connect: { values?: FieldValues; callback?: Record<string, string>; routes: Routes };
  /** Renewing the login; required when the Connector has tokenRefresh. */
  refresh?: { routes: Routes };
  textPost: ContractPost;
  imagePost?: ContractPost;
  videoPost?: ContractPost & {
    /** A route of the upload that fails with a 503: publishing must fail as retryable, without trying again by itself. */
    interruptedRoute: string;
  };
  /** The request that creates the post on the network: it must be sent exactly once per published post. */
  createPostRoute: string;
  /** What the network answers when the login is dead, for createPostRoute. */
  unauthorizedResponse: () => Response;
  /** What the network answers when it refuses the content itself, for createPostRoute. */
  rejectedResponse: () => Response;
}

function buildContext(fixture: ConnectorContractInput, network: FakeNetwork): ConnectorContext {
  return { app: fixture.app, channel: structuredClone(fixture.channel), fetch: network.fetch };
}

/** Publishes once, as the upload queue does: the post, or the ConnectorError it was refused with. */
async function publish(connector: AnyConnector, ctx: ConnectorContext, post: ContractPost): Promise<Published | ConnectorError> {
  try {
    return await connector.publish(ctx, { text: post.text, media: post.media, options: post.options as never });
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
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

    it("connects at least one Channel with a login", async () => {
      const network = createFakeNetwork(fixture.connect.routes);
      const channels =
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

      expect(channels.length).toBeGreaterThan(0);
      for (const channel of channels) {
        expect(channel.platformUserId).not.toBe("");
        expect(channel.tokens.accessToken).not.toBe("");
      }
    });

    if (connector.tokenRefresh) {
      it("renews a login", async () => {
        expect(fixture.refresh, "a Connector with tokenRefresh needs a refresh fixture").toBeDefined();
        const network = createFakeNetwork(fixture.refresh?.routes ?? {});
        const tokens = await connector.tokenRefresh!.refreshTokens({ app: fixture.app, channel: structuredClone(fixture.channel), fetch: network.fetch });

        expect(tokens.accessToken).not.toBe("");
      });
    }

    it("publishes a text post, creating it exactly once", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      const result = await publish(connector, buildContext(fixture, network), fixture.textPost);

      expect(result).not.toBeInstanceOf(ConnectorError);
      expect((result as Published).platformPostId).not.toBe("");
      expect(countRequests(network, fixture.createPostRoute)).toBe(1);
    });

    if (fixture.imagePost) {
      const imagePost = fixture.imagePost;
      it("publishes a post with images, creating it exactly once", async () => {
        const network = createFakeNetwork(imagePost.routes);
        const result = await publish(connector, buildContext(fixture, network), imagePost);

        expect(result).not.toBeInstanceOf(ConnectorError);
        expect(countRequests(network, fixture.createPostRoute)).toBe(1);
      });
    }

    if (fixture.videoPost) {
      const videoPost = fixture.videoPost;
      it("publishes a video once", async () => {
        const network = createFakeNetwork(videoPost.routes);
        const result = await publish(connector, buildContext(fixture, network), videoPost);

        expect(result).not.toBeInstanceOf(ConnectorError);
        expect(countRequests(network, fixture.createPostRoute)).toBe(1);
      });

      it("fails an interrupted video upload as retryable, without trying again by itself", async () => {
        const network = createFakeNetwork(videoPost.routes);
        network.on(videoPost.interruptedRoute, () => new Response("upstream unavailable", { status: 503 }));
        const result = await publish(connector, buildContext(fixture, network), videoPost);

        expect(result).toMatchObject({ isRetryable: true, needsReconnect: false });
        expect(countRequests(network, videoPost.interruptedRoute)).toBe(1);
      });
    }

    it("reports refused content as final: no retry, no reconnect", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, fixture.rejectedResponse);
      const result = await publish(connector, buildContext(fixture, network), fixture.textPost);

      expect(result).toBeInstanceOf(ConnectorError);
      expect(result).toMatchObject({ isRetryable: false, needsReconnect: false });
    });

    it("reports a rate limit as retryable, keeping the network's Retry-After", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, () => new Response(JSON.stringify({ error: "RateLimitExceeded" }), { status: 429, headers: { "retry-after": "120" } }));
      const result = await publish(connector, buildContext(fixture, network), fixture.textPost);

      expect(result).toBeInstanceOf(ConnectorError);
      expect(result).toMatchObject({ isRetryable: true, retryAfterMs: 120_000 });
    });

    it("reports a dead login as needing a reconnect", async () => {
      const network = createFakeNetwork(fixture.textPost.routes);
      network.on(fixture.createPostRoute, fixture.unauthorizedResponse);
      const result = await publish(connector, buildContext(fixture, network), fixture.textPost);

      expect(result).toBeInstanceOf(ConnectorError);
      expect(result).toMatchObject({ needsReconnect: true });
    });
  });
}
