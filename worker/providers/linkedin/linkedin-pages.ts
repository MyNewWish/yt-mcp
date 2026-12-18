// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * LinkedIn Pages: posts as a Company Page through the user's own Community Management API app.
 * One sign-in connects every Page the member administers, one Account each. Uploads and the post
 * are the profile Provider's, with the organization as author and owner.
 */
import { z } from "zod";
import type { JsonObject } from "../../../shared/domain";
import { defineProvider, ProviderError, type ConnectedAccount } from "../../provider";
import { buildLinkedInAuthorizeUrl, callLinkedIn, LINKEDIN_API, LINKEDIN_ORGANIZATION_META, LINKEDIN_CONTENT, publishLinkedInPost, refreshLinkedInTokens, requestLinkedInTokens, validateLinkedInPost, type LinkedInCallContext } from "./linkedin-api";

/** https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role */
const SCOPES = ["w_organization_social", "r_organization_admin"];
/** The roles that may post as the Page; the others (analyst, curator…) can't. */
const POSTING_ROLES = ["ADMINISTRATOR", "CONTENT_ADMINISTRATOR"] as const;
/** One page of the member's roles; nobody administers more Pages than this in practice. */
const MAX_ACL_COUNT = 100;
const FORBIDDEN_HINT = "Check that your LinkedIn app has the Community Management API product and that you are still an administrator or content administrator of the Page.";

/** The organization id in an ACL element; LinkedIn names the field `organization` or `organizationTarget`. */
function readOrganizationId(acl: JsonObject): string | null {
  const urn = typeof acl.organization === "string" ? acl.organization : typeof acl.organizationTarget === "string" ? acl.organizationTarget : "";
  return /^urn:li:organization:(\d+)$/.exec(urn)?.[1] ?? null;
}

/** A logo's download address; a missing logo is no reason to fail the connect. */
async function readLogoUrl(call: LinkedInCallContext, organization: JsonObject): Promise<string | null> {
  const logo = (organization.logoV2 ?? {}) as JsonObject;
  const asset = typeof logo.cropped === "string" ? logo.cropped : typeof logo.original === "string" ? logo.original : null;
  const id = asset ? /^urn:li:digitalmediaAsset:(.+)$/.exec(asset)?.[1] : null;
  if (!id) return null;
  try {
    // A logo asset is readable as the image with the same id.
    const { data } = await callLinkedIn(call, `${LINKEDIN_API}/rest/images/${encodeURIComponent(`urn:li:image:${id}`)}`, {}, "LinkedIn Page logo");
    return typeof data.downloadUrl === "string" ? data.downloadUrl : null;
  } catch {
    return null;
  }
}

/** The LinkedIn Pages Provider: posts as the Company Pages the member administers. */
export const linkedinPagesProvider = defineProvider({
  id: "linkedin_pages",
  name: "LinkedIn Pages",
  icon: "linkedin",
  guide: {
    summary: "Posts as your LinkedIn Company Pages through your own LinkedIn app with the Community Management API, which LinkedIn reviews.",
    portalUrl: "https://www.linkedin.com/developers/apps",
    docsUrl: "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview",
    estimatedMinutes: 30,
    steps: [
      {
        title: "Create a separate LinkedIn app",
        body: "Open **LinkedIn Developers › Create app** and link it to your **verified** Company Page; the Page's Super admin confirms the link. Make a new app even if you already have one for LinkedIn (personal): LinkedIn only grants the Community Management API to an app with no other products.",
        link: { label: "Create a LinkedIn app", url: "https://www.linkedin.com/developers/apps/new" },
      },
      {
        title: "Request the Community Management API",
        body: "On the app's **Products** tab, request **Community Management API** and fill in the form. LinkedIn reviews it by hand and wants a registered organization behind the Page; approval can take weeks. You start on the **Development** tier, which is enough to post to your own Pages; the **Standard** tier needs a second review with a screen recording.",
      },
      {
        title: "Add the redirect URL",
        body: "On the **Auth** tab, under **OAuth 2.0 settings**, add this **Authorized redirect URL**.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the keys",
        body: "On the same **Auth** tab, copy the **Client ID** and the **Primary Client Secret** into the form below. Then connect: you sign in as yourself, and every Page you administer becomes an Account.",
      },
    ],
    testModeNotes: [
      "Only Pages where you are an administrator or content administrator are connected.",
      "Community Management apps usually get a refresh token, so logins renew themselves. If yours doesn't, Fanout warns you a week before the 60-day login ends.",
    ],
  },
  appFields: [
    { key: "clientId", label: "Client ID", help: "On the app's Auth tab.", pattern: "^[A-Za-z0-9]{8,}$" },
    { key: "clientSecret", label: "Primary Client Secret", help: "On the app's Auth tab.", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "none",
    buildAuthorizeUrl: ({ app, redirectUri, state }) => buildLinkedInAuthorizeUrl(app, redirectUri, state, SCOPES),
    async exchangeCode({ app, redirectUri, code, fetch }) {
      const tokens = await requestLinkedInTokens(fetch, app, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, "LinkedIn sign-in failed", null);
      const call: LinkedInCallContext = { fetch, token: tokens.accessToken, forbiddenHint: FORBIDDEN_HINT };
      const { data: acls } = await callLinkedIn(call, `${LINKEDIN_API}/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=${MAX_ACL_COUNT}`, {}, "LinkedIn Page list");
      const elements = (Array.isArray(acls.elements) ? acls.elements : []) as JsonObject[];
      const ids = [...new Set(elements.filter((acl) => (POSTING_ROLES as readonly unknown[]).includes(acl.role)).flatMap((acl) => readOrganizationId(acl) ?? []))];
      if (ids.length === 0) {
        throw new ProviderError(
          "LinkedIn found no Company Page you can post to. You must be an administrator or content administrator of the Page, and your LinkedIn app must have the Community Management API approved.",
        );
      }
      // Rest.li list syntax: the parentheses and commas stay unencoded.
      const { data: lookup } = await callLinkedIn(call, `${LINKEDIN_API}/rest/organizationsLookup?ids=List(${ids.join(",")})`, {}, "LinkedIn Page lookup");
      const results = (lookup.results ?? {}) as Record<string, JsonObject>;
      return Promise.all(
        ids.map(async (id): Promise<ConnectedAccount> => {
          const organization = results[id] ?? {};
          return {
            platformUserId: id,
            // No username, so the Account is labelled with the company name rather than its URL slug.
            username: null,
            displayName: typeof organization.localizedName === "string" ? organization.localizedName : null,
            avatarUrl: await readLogoUrl(call, organization),
            tokens,
            meta: { ...LINKEDIN_ORGANIZATION_META },
          };
        }),
      );
    },
  },
  tokenRefresh: {
    refreshAheadMs: 7 * 86_400_000,
    isRenewedInBackground: false,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    refreshTokens: refreshLinkedInTokens,
  },
  content: LINKEDIN_CONTENT,
  // LinkedIn limits calls per endpoint, per app and per member, and publishes no numbers (the app's Analytics tab shows them); a hit answers 429.
  // https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits
  rateLimits: [],
  options: z.object({}),
  validatePost: validateLinkedInPost,
  publish: (ctx, input) => publishLinkedInPost(ctx, input, FORBIDDEN_HINT),
});
