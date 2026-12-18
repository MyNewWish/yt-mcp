// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Signed, expiring links to media and thumbnails. Networks that fetch media themselves (Instagram,
 * Threads, Facebook) get one; nothing else can read the files.
 */
import type { MediaId } from "../../shared/domain";
import { signText, verifySignature } from "../crypto";

/** How long a link works; long enough for a network that processes slowly. */
const LINK_LIFETIME_MS = 24 * 3_600_000;

/** What a link opens: the file itself or its thumbnail. */
export const MEDIA_LINK_PURPOSES = ["media", "thumbnail"] as const;
/** What a link opens. */
export type MediaLinkPurpose = (typeof MEDIA_LINK_PURPOSES)[number];

function buildPath(mediaId: MediaId, purpose: MediaLinkPurpose): string {
  return purpose === "media" ? `/media/${mediaId}` : `/media/${mediaId}/thumbnail`;
}

/** A signed link that works for a day. */
export async function createMediaLink(secret: string, origin: string, mediaId: MediaId, purpose: MediaLinkPurpose, now = Date.now()): Promise<string> {
  const expiresAt = now + LINK_LIFETIME_MS;
  const signature = await signText(secret, `${purpose}-link`, `${mediaId}.${expiresAt}`);
  return `${origin}${buildPath(mediaId, purpose)}?exp=${expiresAt}&sig=${signature}`;
}

/**
 * What an MCP upload URL allows: one file of this type and size, under this id, within the hour. It
 * names the email and AI client that asked for it, so the upload's Activity entry is theirs.
 */
export interface UploadGrant {
  mediaId: MediaId;
  type: string;
  sizeBytes: number;
  filename: string;
  expiresAt: number;
  email: string;
  clientId: string;
  clientName: string;
}

/** How long an upload URL works. */
export const UPLOAD_LINK_LIFETIME_MS = 3_600_000;

function describeUpload(grant: UploadGrant): string {
  return JSON.stringify([grant.mediaId, grant.type, grant.sizeBytes, grant.filename, grant.expiresAt, grant.email, grant.clientId, grant.clientName]);
}

/** A signed URL to PUT one file to. It works once: the id it names can only be stored once. */
export async function createUploadLink(secret: string, origin: string, grant: UploadGrant): Promise<string> {
  const signature = await signText(secret, "upload-link", describeUpload(grant));
  const query = new URLSearchParams({
    type: grant.type,
    size: String(grant.sizeBytes),
    name: grant.filename,
    exp: String(grant.expiresAt),
    email: grant.email,
    client: grant.clientId,
    clientName: grant.clientName,
    sig: signature,
  });
  return `${origin}/media/uploads/${grant.mediaId}?${query}`;
}

/** The upload an URL allows, or null when it's forged or expired. */
export async function readUploadLink(secret: string, mediaId: MediaId, url: URL, now = Date.now()): Promise<UploadGrant | null> {
  const grant: UploadGrant = {
    mediaId,
    type: url.searchParams.get("type") ?? "",
    sizeBytes: Number(url.searchParams.get("size")),
    filename: url.searchParams.get("name") ?? "",
    expiresAt: Number(url.searchParams.get("exp")),
    email: url.searchParams.get("email") ?? "",
    clientId: url.searchParams.get("client") ?? "",
    clientName: url.searchParams.get("clientName") ?? "",
  };
  const signature = url.searchParams.get("sig");
  if (!signature || !Number.isFinite(grant.expiresAt) || grant.expiresAt < now) return null;
  return (await verifySignature(secret, "upload-link", describeUpload(grant), signature).catch(() => false)) ? grant : null;
}

/** Whether a link is genuine and unexpired. */
export async function isMediaLinkValid(secret: string, mediaId: MediaId, purpose: MediaLinkPurpose, url: URL, now = Date.now()): Promise<boolean> {
  const expiresAt = Number(url.searchParams.get("exp"));
  const signature = url.searchParams.get("sig");
  if (!signature || !Number.isFinite(expiresAt) || expiresAt < now) return false;
  return verifySignature(secret, `${purpose}-link`, `${mediaId}.${expiresAt}`, signature).catch(() => false);
}
