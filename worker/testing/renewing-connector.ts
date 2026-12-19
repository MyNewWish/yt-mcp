// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A minimal Connector whose logins expire and renew, for testing the scheduler's token refresh before a
 * real one (X, ticket 13) exists. Tests add it to the registry with vi.mock. Its network is
 * https://renewing.example, answered by `answerRenewingNetwork`.
 */
import { z } from "zod";
import type { Tokens } from "../../shared/domain";
import { defineConnector, ConnectorError, type AnyConnector } from "../connector";
import type { FakeNetwork } from "./fake-network";

const ORIGIN = "https://renewing.example";
const HOUR_MS = 3_600_000;
/** Channels whose name starts with this have a revoked login: renewing it is refused. */
export const REVOKED_NAME_PREFIX = "revoked";

/** Connect with any `name`; `canRenew: "no"` gives a login without a refresh token. */
export const renewingConnector = defineConnector({
  id: "renewing",
  name: "Renewing",
  icon: "renewing",
  guide: { summary: "A test network.", docsUrl: `${ORIGIN}/docs`, estimatedMinutes: 1, steps: [], testModeNotes: [] },
  appFields: [],
  connect: {
    kind: "credentials",
    fields: [
      { key: "name", label: "Name" },
      { key: "canRenew", label: "Can renew", isOptional: true },
    ],
    async verifyCredentials({ values }) {
      const name = String(values.name);
      const canRenew = values.canRenew !== "no";
      const now = Date.now();
      return [
        {
          platformUserId: name,
          username: name,
          displayName: null,
          avatarUrl: null,
          // Access lasts an hour; a login that can't renew lasts 60 days, like LinkedIn's.
          tokens: {
            accessToken: `access-${name}-0`,
            refreshToken: canRenew ? `refresh-${name}` : null,
            expiresAt: canRenew ? now + HOUR_MS : now + 60 * 24 * HOUR_MS,
            refreshExpiresAt: canRenew ? now + 365 * 24 * HOUR_MS : null,
            secret: null,
          },
          meta: {},
        },
      ];
    },
  },
  tokenRefresh: {
    refreshAheadMs: 10 * 60_000,
    isRenewedInBackground: true,
    canRefresh: (tokens: Tokens) => tokens.refreshToken !== null,
    async refreshTokens(ctx) {
      const response = await ctx.fetch(`${ORIGIN}/token`, { method: "POST", body: ctx.channel.tokens.refreshToken });
      if (response.status === 400) throw new ConnectorError("The login was revoked.", { needsReconnect: true });
      if (!response.ok) throw new ConnectorError("The network is down.", { isRetryable: true });
      const { accessToken } = (await response.json()) as { accessToken: string };
      return { ...ctx.channel.tokens, accessToken, expiresAt: Date.now() + HOUR_MS };
    },
  },
  content: {
    maxChars: 500,
    charCount: "graphemes",
    needsMedia: false,
    images: { maxCount: 0, types: [] },
    videos: { maxCount: 0, types: [] },
    allowsMixedMedia: false,
  },
  rateLimits: [],
  options: z.object({}),
  async publish(ctx, input) {
    const response = await ctx.fetch(`${ORIGIN}/posts`, { method: "POST", headers: { authorization: `Bearer ${ctx.channel.tokens.accessToken}` }, body: input.text });
    if (response.status === 401) throw new ConnectorError("The login expired.", { needsReconnect: true });
    const { id } = (await response.json()) as { id: string };
    return { kind: "done", platformPostId: id, url: `${ORIGIN}/posts/${id}`, spent: {}, finish: null };
  },
}) as unknown as AnyConnector;

/** The renewing network: renewals it made, and posts with the token each used. */
export interface RenewingNetwork {
  renewals: string[];
  posts: { text: string; token: string }[];
}

/** Answers token renewals (refused for a dead refresh token) and posts (refused with an expired token). */
export function answerRenewingNetwork(network: FakeNetwork): RenewingNetwork {
  const answers: RenewingNetwork = { renewals: [], posts: [] };
  const issued = new Map<string, number>();
  network.on(`POST ${ORIGIN}/token`, async (request) => {
    const refreshToken = await request.text();
    if (refreshToken.startsWith(`refresh-${REVOKED_NAME_PREFIX}`)) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const count = (issued.get(refreshToken) ?? 0) + 1;
    issued.set(refreshToken, count);
    answers.renewals.push(refreshToken);
    return Response.json({ accessToken: `access-${refreshToken.replace("refresh-", "")}-${count}` });
  });
  network.on(`POST ${ORIGIN}/posts`, async (request) => {
    const token = (request.headers.get("authorization") ?? "").replace("Bearer ", "");
    answers.posts.push({ text: await request.text(), token });
    return Response.json({ id: `p${answers.posts.length}` });
  });
  return answers;
}
