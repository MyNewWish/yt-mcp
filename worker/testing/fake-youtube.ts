// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A fake YouTube: Google's token endpoint, the channel list, resumable upload sessions that answer
 * status checks with the bytes they hold, processing details and custom thumbnails.
 */
import type { Routes } from "./connector-contract";

export const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";
/** Where `@googleapis/youtube` sends its calls. */
export const YOUTUBE_LIBRARY_API = "https://youtube.googleapis.com/youtube/v3";
export const YOUTUBE_START_UPLOAD = "POST https://www.googleapis.com/upload/youtube/v3/videos";
export const YOUTUBE_UPLOAD = "PUT https://www.googleapis.com/upload/youtube/v3/videos";
export const YOUTUBE_SET_THUMBNAIL = "POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set";
export const YOUTUBE_TOKEN = "POST https://oauth2.googleapis.com/token";

/** An upload session the fake holds. */
interface FakeSession {
  sizeBytes: number;
  receivedBytes: number;
  metadata: { snippet: Record<string, unknown>; status: Record<string, unknown> };
  videoId: string | null;
  isExpired: boolean;
}

export interface FakeYouTube {
  routes: Routes;
  sessions: Map<string, FakeSession>;
  /** Videos made, in order. */
  videos: { id: string; metadata: FakeSession["metadata"] }[];
  /** Thumbnails set: video id and bytes. */
  thumbnails: { videoId: string; sizeBytes: number }[];
  /** Status checks before a video counts as processed. */
  processingCheckCount: number;
  /** What the next sign-in lists; each sign-in gets its own login, numbered from 1. */
  channels: { id: string; snippet: Record<string, unknown> }[];
  /** Revokes sign-in `n`'s login: renewals get invalid_grant and its access tokens 401. */
  revokeSignIn(n: number): void;
  reset(): void;
}

const googleError = (status: number, reason: string, message: string) => Response.json({ error: { code: status, message, errors: [{ reason, message }] } }, { status });

export function createFakeYouTube(): FakeYouTube {
  let nextId = 1;
  let signInCount = 0;
  const revokedSignIns = new Set<number>();
  // Sign-in 1 keeps the plain names older tests read; later ones are suffixed.
  const suffix = (n: number) => (n === 1 ? "" : `-${n}`);
  const signInOf = (token: string) => Number(/-(\d+)$/.exec(token)?.[1] ?? 1);
  const checksById = new Map<string, number>();
  const defaultChannels = () => [
    { id: "UC_rye", snippet: { title: "Rye & Co.", customUrl: "@ryeandco", thumbnails: { default: { url: "https://yt3.ggpht.com/rye.jpg" } } } },
    { id: "UC_crumb", snippet: { title: "Crumb Shots", customUrl: "@crumbshots", thumbnails: {} } },
  ];
  const fake: FakeYouTube = {
    routes: {},
    sessions: new Map(),
    videos: [],
    thumbnails: [],
    processingCheckCount: 1,
    channels: defaultChannels(),
    revokeSignIn: (n) => revokedSignIns.add(n),
    reset: () => {
      fake.sessions.clear();
      fake.videos.length = 0;
      fake.thumbnails.length = 0;
      fake.processingCheckCount = 1;
      fake.channels = defaultChannels();
      checksById.clear();
      revokedSignIns.clear();
    },
  };
  const isAuthorized = (request: Request) => {
    const token = /^Bearer (ya29\..*)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    return token !== undefined && !revokedSignIns.has(signInOf(token));
  };
  fake.routes = {
    [YOUTUBE_TOKEN]: async (request) => {
      const form = new URLSearchParams(await request.text());
      if (!form.get("client_secret")) return Response.json({ error: "invalid_client", error_description: "The OAuth client was not found." }, { status: 401 });
      if (form.get("grant_type") === "authorization_code") {
        if (!form.get("code_verifier")) return Response.json({ error: "invalid_grant", error_description: "Missing code verifier." }, { status: 400 });
        const n = ++signInCount;
        return Response.json({ access_token: `ya29.first${suffix(n)}`, expires_in: 3599, refresh_token: `1//refresh${suffix(n)}`, scope: "youtube.upload youtube.readonly", token_type: "Bearer" });
      }
      const n = signInOf(form.get("refresh_token") ?? "");
      if (revokedSignIns.has(n)) return Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });
      // A renewal answers without a new refresh token, as Google does.
      return Response.json({ access_token: `ya29.renewed${suffix(n)}`, expires_in: 3599, token_type: "Bearer" });
    },
    [`GET ${YOUTUBE_LIBRARY_API}/channels`]: (request) => {
      if (!isAuthorized(request)) return googleError(401, "authError", "Invalid Credentials");
      return Response.json({ items: fake.channels });
    },
    [YOUTUBE_START_UPLOAD]: async (request) => {
      if (!isAuthorized(request)) return googleError(401, "authError", "Invalid Credentials");
      const metadata = (await request.json()) as FakeSession["metadata"];
      const uploadId = `up${nextId++}`;
      fake.sessions.set(uploadId, { sizeBytes: Number(request.headers.get("x-upload-content-length")), receivedBytes: 0, metadata, videoId: null, isExpired: false });
      return new Response(null, { headers: { location: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${uploadId}` } });
    },
    [YOUTUBE_UPLOAD]: async (request) => {
      const session = fake.sessions.get(new URL(request.url).searchParams.get("upload_id") ?? "");
      if (!session || session.isExpired) return googleError(404, "notFound", "Upload session not found.");
      const done = () => Response.json({ id: session.videoId, snippet: session.metadata.snippet, status: session.metadata.status }, { status: 201 });
      const incomplete = () => new Response(null, { status: 308, headers: session.receivedBytes > 0 ? { range: `bytes=0-${session.receivedBytes - 1}` } : {} });
      const contentRange = request.headers.get("content-range") ?? "";
      if (contentRange.startsWith("bytes */")) return session.videoId ? done() : incomplete();
      const [, start, end, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(contentRange) ?? [];
      const bytes = (await request.arrayBuffer()).byteLength;
      if (Number(total) !== session.sizeBytes || Number(start) > session.receivedBytes || bytes !== Number(end) - Number(start) + 1) return googleError(400, "badContent", "Content-Range doesn't match.");
      session.receivedBytes = Math.max(session.receivedBytes, Number(end) + 1);
      if (session.receivedBytes < session.sizeBytes) return incomplete();
      if (!session.videoId) {
        session.videoId = `vid${nextId++}`;
        fake.videos.push({ id: session.videoId, metadata: session.metadata });
      }
      return done();
    },
    [`GET ${YOUTUBE_API}/videos`]: (request) => {
      const id = new URL(request.url).searchParams.get("id") ?? "";
      const checks = (checksById.get(id) ?? 0) + 1;
      checksById.set(id, checks);
      const processingStatus = checks > fake.processingCheckCount ? "succeeded" : "processing";
      return Response.json({ items: fake.videos.some((v) => v.id === id) ? [{ id, processingDetails: { processingStatus } }] : [] });
    },
    [YOUTUBE_SET_THUMBNAIL]: async (request) => {
      const videoId = new URL(request.url).searchParams.get("videoId") ?? "";
      fake.thumbnails.push({ videoId, sizeBytes: (await request.arrayBuffer()).byteLength });
      return Response.json({ items: [{ default: { url: `https://i.ytimg.com/vi/${videoId}/default.jpg` } }] });
    },
  };
  return fake;
}
