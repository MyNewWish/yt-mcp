// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/providers: the Providers grid, the setup wizard and connecting Accounts. */
import { Hono } from "hono";
import { recordAccountsConnected, recordActivity } from "../activity/activity-log";
import type { ProviderDetail, ProviderSummary } from "../../shared/api";
import type { FieldValues } from "../../shared/provider-data";
import { countAccountsByProvider, saveConnectedAccounts, toAccountSummary } from "../accounts/account-store";
import { deleteProviderApp, listSavedAppProviderIds, mergeAppValues, readProviderApp, toAppView, writeProviderApp } from "../accounts/provider-app-store";
import { createPkceChallenge, createRandomToken } from "../crypto";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse, createProviderErrorResponse } from "../http/errors";
import { readJsonObject, validateFieldValues } from "../http/field-values";
import { ProviderError, toOptionsJsonSchema, type AnyProvider } from "../provider";
import { findProvider, PROVIDERS } from "../providers/registry";

/** How long a connect sign-in may take before its state expires. */
const CONNECT_STATE_LIFETIME_MS = 15 * 60_000;

/** A Provider in the grid. */
function toProviderSummary(provider: AnyProvider, accountCount: number, isAppSaved: boolean): ProviderSummary {
  return {
    id: provider.id,
    name: provider.name,
    icon: provider.icon,
    summary: provider.guide.summary,
    isAppConfigured: provider.appFields.length === 0 || isAppSaved,
    accountCount,
    content: provider.content,
    optionsSchema: toOptionsJsonSchema(provider),
    hasComposerHints: provider.loadComposerHints !== undefined,
    setupUrl: `/providers/${provider.id}`,
  };
}

/** Every Provider with its Account count. */
export async function listProviderSummaries(env: Env): Promise<ProviderSummary[]> {
  const [counts, savedApps] = await Promise.all([countAccountsByProvider(env.DB), listSavedAppProviderIds(env.DB)]);
  return PROVIDERS.map((provider) => toProviderSummary(provider, counts.get(provider.id) ?? 0, savedApps.has(provider.id)));
}

/** Where a Provider's sign-in sends the browser back to; the user registers it in their Provider App. */
export function buildCallbackUrl(origin: string, provider: AnyProvider): string {
  return `${origin}/oauth/${provider.id}/callback`;
}

/** Everything the setup wizard shows. */
async function readProviderDetail(env: Env, provider: AnyProvider, origin: string): Promise<ProviderDetail> {
  const accountCount = (await countAccountsByProvider(env.DB)).get(provider.id) ?? 0;
  const saved = provider.appFields.length > 0 ? await readProviderApp(env, provider.id) : null;
  return {
    ...toProviderSummary(provider, accountCount, saved !== null),
    guide: provider.guide,
    appFields: provider.appFields,
    ...toAppView(provider.appFields, saved),
    connectKind: provider.connect.kind,
    credentialFields: provider.connect.kind === "credentials" ? provider.connect.fields : [],
    callbackUrl: provider.connect.kind === "oauth" ? buildCallbackUrl(origin, provider) : null,
    rateLimits: provider.rateLimits,
  };
}

/** The /api/providers routes; signed in. */
export const providerRoutes = new Hono<AppEnv>();

providerRoutes.get("/", async (c) => c.json(await listProviderSummaries(c.env)));

providerRoutes.get("/:providerId", async (c) => {
  const provider = findProvider(c.req.param("providerId"));
  if (!provider) return createErrorResponse("not_found", "No such Provider.");
  return c.json(await readProviderDetail(c.env, provider, new URL(c.req.url).origin));
});

providerRoutes.put("/:providerId/app", async (c) => {
  const provider = findProvider(c.req.param("providerId"));
  if (!provider) return createErrorResponse("not_found", "No such Provider.");
  if (provider.appFields.length === 0) return createErrorResponse("validation", `${provider.name} needs no developer app.`);
  const body = await readJsonObject(c.req.raw);
  const typed = (body?.values ?? {}) as FieldValues;
  const values = mergeAppValues(provider.appFields, typed, await readProviderApp(c.env, provider.id));
  const problem = validateFieldValues(provider.appFields, values, "values");
  if (problem) return createErrorResponse("validation", problem.message, problem.field);
  await writeProviderApp(c.env, provider.id, values);
  // Never the values: the log mustn't leak a secret.
  await recordActivity(c.env.DB, c.get("actor"), { action: "provider_app_save", target: { kind: "provider_app", id: provider.id, label: provider.name } });
  return c.json(await readProviderDetail(c.env, provider, new URL(c.req.url).origin));
});

providerRoutes.delete("/:providerId/app", async (c) => {
  const provider = findProvider(c.req.param("providerId"));
  if (!provider) return createErrorResponse("not_found", "No such Provider.");
  await deleteProviderApp(c.env, provider.id);
  await recordActivity(c.env.DB, c.get("actor"), { action: "provider_app_remove", target: { kind: "provider_app", id: provider.id, label: provider.name } });
  return c.body(null, 204);
});

providerRoutes.post("/:providerId/connect", async (c) => {
  const provider = findProvider(c.req.param("providerId"));
  if (!provider) return createErrorResponse("not_found", "No such Provider.");
  const body = await readJsonObject(c.req.raw);
  if (provider.connect.kind === "oauth") {
    const app = await readProviderApp(c.env, provider.id);
    if (!app) return createErrorResponse("provider_app_missing", `Add your ${provider.name} app first.`);
    const state = createRandomToken();
    const codeVerifier = provider.connect.pkce === "none" ? null : createRandomToken(48);
    const codeChallenge = codeVerifier ? await createPkceChallenge(codeVerifier, provider.connect.pkce === "s256_hex" ? "hex" : "base64url") : null;
    await c.env.DB.prepare("INSERT INTO oauth_states (state, kind, data, expires_at) VALUES (?, 'connect', ?, ?)")
      .bind(state, JSON.stringify({ providerId: provider.id, codeVerifier }), Date.now() + CONNECT_STATE_LIFETIME_MS)
      .run();
    const redirectUri = buildCallbackUrl(new URL(c.req.url).origin, provider);
    return c.json({ redirectUrl: provider.connect.buildAuthorizeUrl({ app, redirectUri, state, codeChallenge }) });
  }
  const values = (body?.values ?? {}) as FieldValues;
  const problem = validateFieldValues(provider.connect.fields, values, "values");
  if (problem) return createErrorResponse("validation", problem.message, problem.field);

  let connected;
  try {
    connected = await provider.connect.verifyCredentials({ values, fetch });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return createProviderErrorResponse(error);
  }
  const accounts = await saveConnectedAccounts(c.env, provider, connected);
  await recordAccountsConnected(c.env.DB, c.get("actor"), provider.id, accounts);
  const now = Date.now();
  return c.json({ accounts: await Promise.all(accounts.map((a) => toAccountSummary(c.env.DB, a, now))) });
});
