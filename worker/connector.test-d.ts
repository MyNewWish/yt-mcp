// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { defineConnector, type AnyConnector, type Connector, type Published } from "./connector";
import { echoConnector } from "./testing/echo-connector";

describe("Connector interface", () => {
  it("types publish's options from the connector's options schema", () => {
    expectTypeOf(echoConnector).toEqualTypeOf<Connector<typeof echoConnector.options>>();
    type Input = Parameters<typeof echoConnector.publish>[1];
    expectTypeOf<Input["options"]>().toEqualTypeOf<{ audience: "public" | "followers"; tags: string[] }>();
  });

  it("lets every connector sit in one registry list", () => {
    expectTypeOf(echoConnector).toExtend<AnyConnector>();
  });

  it("refuses a publish whose options don't match the schema", () => {
    const { publish: _p, options: _o, validatePost: _v, estimateCost: _e, ...rest } = echoConnector;
    defineConnector({
      ...rest,
      options: z.object({ title: z.string() }),
      // @ts-expect-error options.audience is not in this schema
      publish: async (_ctx, input) => ({ platformPostId: input.options.audience, url: null, spent: {} }),
    });
  });

  it("supports connectors that connect with typed credentials and have no developer app", () => {
    const { connect: _c, appFields: _a, ...rest } = echoConnector;
    const credentialsConnector = defineConnector({
      ...rest,
      appFields: [],
      connect: {
        kind: "credentials",
        fields: [
          { key: "handle", label: "Handle" },
          { key: "appPassword", label: "App password", isSecret: true },
        ],
        verifyCredentials: async ({ values }) => [
          {
            platformUserId: values.handle ?? "",
            username: values.handle ?? null,
            displayName: null,
            avatarUrl: null,
            tokens: { accessToken: "t", refreshToken: null, expiresAt: null, refreshExpiresAt: null, secret: values.appPassword ?? null },
            meta: {},
          },
        ],
      },
    });
    expectTypeOf(credentialsConnector).toExtend<AnyConnector>();
  });

  it("publishes in one call that reports what it spent", () => {
    expectTypeOf<ReturnType<AnyConnector["publish"]>>().toEqualTypeOf<Promise<Published>>();
    expectTypeOf<Published["spent"]>().toEqualTypeOf<Partial<Record<"post" | "upload" | "quota_unit", number>>>();
  });
});
