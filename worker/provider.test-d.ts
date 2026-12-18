// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { defineProvider, type AnyProvider, type Provider, type StepResult } from "./provider";
import { echoProvider } from "./testing/echo-provider";

describe("Provider interface", () => {
  it("types the publish step's options from the provider's options schema", () => {
    expectTypeOf(echoProvider).toEqualTypeOf<Provider<typeof echoProvider.options>>();
    type Input = Parameters<typeof echoProvider.publish>[1];
    expectTypeOf<Input["options"]>().toEqualTypeOf<{ audience: "public" | "followers"; tags: string[] }>();
  });

  it("lets every provider sit in one registry list", () => {
    expectTypeOf(echoProvider).toExtend<AnyProvider>();
  });

  it("refuses a publish step whose options don't match the schema", () => {
    const { publish: _p, options: _o, validatePost: _v, estimateCost: _e, ...rest } = echoProvider;
    defineProvider({
      ...rest,
      options: z.object({ title: z.string() }),
      // @ts-expect-error options.audience is not in this schema
      publish: async (_ctx, input) => ({ kind: "done", platformPostId: input.options.audience, url: null, spent: {} }),
    });
  });

  it("supports providers that connect with typed credentials and have no developer app", () => {
    const { connect: _c, appFields: _a, ...rest } = echoProvider;
    const credentialsProvider = defineProvider({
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
    expectTypeOf(credentialsProvider).toExtend<AnyProvider>();
  });

  it("has exactly three step outcomes, each reporting what it spent", () => {
    expectTypeOf<StepResult["kind"]>().toEqualTypeOf<"done" | "wait" | "error">();
    expectTypeOf<StepResult["spent"]>().toEqualTypeOf<Partial<Record<"post" | "upload" | "quota_unit", number>>>();
  });
});
