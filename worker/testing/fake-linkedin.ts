// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A fake LinkedIn: the login, image and video uploads (4 MB pre-signed parts), posts, and the
 * Company Pages a member administers (organization ACLs, organization lookup and logos).
 */
import type { Routes } from "./provider-contract";

export const LINKEDIN_API = "https://api.linkedin.com";
export const LINKEDIN_CREATE_POST = `POST ${LINKEDIN_API}/rest/posts`;
/** Where video parts go; pre-signed, so no login. */
export const LINKEDIN_PART_UPLOAD = "PUT https://www.linkedin.com/dms-uploads/*";
export const LINKEDIN_MEMBER_ID = "yrZCpj2Z12";
const PART_BYTES = 4 * 1024 * 1024;

/** A Company Page and the member's role on it. */
export interface FakeLinkedInPage {
  id: string;
  name: string;
  role: string;
  state: string;
  logoUrn: string | null;
}

/** The Pages a member has a role on: two they may post to, and one they only see analytics for. */
export const LINKEDIN_PAGES: readonly FakeLinkedInPage[] = [
  { id: "2414183", name: "Rye & Co Bakery", role: "ADMINISTRATOR", state: "APPROVED", logoUrn: "urn:li:digitalmediaAsset:C4D0BAQE6V6rj" },
  { id: "5583111", name: "Rye & Co Café", role: "CONTENT_ADMINISTRATOR", state: "APPROVED", logoUrn: null },
  { id: "7700001", name: "Flour Mill Weekly", role: "ANALYST", state: "APPROVED", logoUrn: null },
];

/** The fake LinkedIn: its routes and the posts it holds. */
export interface FakeLinkedIn {
  routes: Routes;
  posts: { urn: string; body: Record<string, unknown> }[];
  /** The owner sent with each image and video upload, in order. */
  uploadOwners: string[];
  /** The Pages the signed-in member has a role on. */
  pages: FakeLinkedInPage[];
  reset(): void;
}

export function createFakeLinkedIn(): FakeLinkedIn {
  let imageCount = 0;
  const fake: FakeLinkedIn = {
    routes: {},
    posts: [],
    uploadOwners: [],
    pages: [...LINKEDIN_PAGES],
    reset: () => {
      fake.posts.length = 0;
      fake.uploadOwners.length = 0;
      fake.pages = [...LINKEDIN_PAGES];
      imageCount = 0;
    },
  };
  fake.routes = {
    "POST https://www.linkedin.com/oauth/v2/accessToken": async (request) => {
      const params = new URLSearchParams(await request.text());
      if (!params.get("client_secret")) return Response.json({ error: "invalid_client" }, { status: 401 });
      if (params.get("refresh_token") === "revoked") return Response.json({ error: "invalid_grant", error_description: "The token has been revoked" }, { status: 400 });
      return Response.json({ access_token: "li-access", expires_in: 5_184_000, refresh_token: "li-refresh", refresh_token_expires_in: 31_536_000, scope: "openid,profile,w_member_social" });
    },
    [`GET ${LINKEDIN_API}/v2/userinfo`]: () => Response.json({ sub: LINKEDIN_MEMBER_ID, name: "Ana Rye", picture: "https://media.licdn.com/a.jpg" }),
    [`POST ${LINKEDIN_API}/rest/images`]: async (request) => {
      fake.uploadOwners.push(((await request.json()) as { initializeUploadRequest: { owner: string } }).initializeUploadRequest.owner);
      imageCount++;
      return Response.json({ value: { uploadUrl: `https://www.linkedin.com/dms-uploads/image-${imageCount}`, image: `urn:li:image:C4D${imageCount}` } });
    },
    [`POST ${LINKEDIN_API}/rest/videos`]: async (request) => {
      if (new URL(request.url).searchParams.get("action") === "finalizeUpload") return new Response(null, { status: 200 });
      const { initializeUploadRequest } = (await request.json()) as { initializeUploadRequest: { owner: string; fileSizeBytes: number } };
      fake.uploadOwners.push(initializeUploadRequest.owner);
      const size = initializeUploadRequest.fileSizeBytes;
      const uploadInstructions = Array.from({ length: Math.ceil(size / PART_BYTES) }, (_, index) => ({
        uploadUrl: `https://www.linkedin.com/dms-uploads/video-part-${index}`,
        firstByte: index * PART_BYTES,
        lastByte: Math.min(size, (index + 1) * PART_BYTES) - 1,
      }));
      return Response.json({ value: { video: "urn:li:video:C5F10", uploadToken: "", uploadInstructions } });
    },
    [LINKEDIN_PART_UPLOAD]: (request) => new Response(null, { status: 201, headers: { etag: `/etag-${new URL(request.url).pathname.split("/").at(-1)}` } }),
    [`GET ${LINKEDIN_API}/rest/videos/*`]: () => Response.json({ status: "AVAILABLE" }),
    // https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
    [`GET ${LINKEDIN_API}/rest/organizationAcls`]: (request) => {
      const query = new URL(request.url).searchParams;
      if (query.get("q") !== "roleAssignee") return Response.json({ status: 400, message: "q is required" }, { status: 400 });
      const elements = fake.pages
        .filter((page) => !query.get("state") || page.state === query.get("state"))
        .map((page) => ({ role: page.role, state: page.state, roleAssignee: `urn:li:person:${LINKEDIN_MEMBER_ID}`, organization: `urn:li:organization:${page.id}` }));
      return Response.json({ elements, paging: { count: elements.length, start: 0, links: [] } });
    },
    // https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api
    [`GET ${LINKEDIN_API}/rest/organizationsLookup`]: (request) => {
      const ids = /^List\((.*)\)$/.exec(new URL(request.url).searchParams.get("ids") ?? "")?.[1]?.split(",") ?? [];
      const results = Object.fromEntries(
        fake.pages
          .filter((page) => ids.includes(page.id))
          .map((page) => [page.id, { id: Number(page.id), localizedName: page.name, vanityName: page.name.toLowerCase().replace(/\W+/g, "-"), ...(page.logoUrn ? { logoV2: { original: page.logoUrn, cropped: page.logoUrn } } : {}) }]),
      );
      return Response.json({ results, statuses: Object.fromEntries(ids.map((id) => [id, 200])), errors: {} });
    },
    [`GET ${LINKEDIN_API}/rest/images/*`]: (request) => {
      const urn = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1) ?? "");
      return Response.json({ id: urn, status: "AVAILABLE", downloadUrl: `https://media.licdn.com/dms/image/${urn.split(":").at(-1)}/logo` });
    },
    [LINKEDIN_CREATE_POST]: async (request) => {
      const urn = `urn:li:share:7${String(fake.posts.length + 1).padStart(18, "0")}`;
      fake.posts.push({ urn, body: (await request.json()) as Record<string, unknown> });
      return new Response(null, { status: 201, headers: { "x-restli-id": urn } });
    },
  };
  return fake;
}
