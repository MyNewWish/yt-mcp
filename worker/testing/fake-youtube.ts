// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A fake YouTube: Google's token endpoint, the channel list, `videos.insert` as Google's library sends
 * it (one multipart request), processing details and custom thumbnails.
 */
import type { Routes } from "./connector-contract";

/** Where `@googleapis/youtube` sends its calls. */
export const YOUTUBE_LIBRARY_API = "https://youtube.googleapis.com/youtube/v3";
/** `videos.insert`: the video's details and bytes in one request. */
export const YOUTUBE_INSERT = "POST https://youtube.googleapis.com/upload/youtube/v3/videos";
/** `videos.list` with processingDetails: has YouTube finished processing the video? */
export const YOUTUBE_PROCESSING_CHECK = "GET https://youtube.googleapis.com/youtube/v3/videos";
export const YOUTUBE_SET_THUMBNAIL = "POST https://youtube.googleapis.com/upload/youtube/v3/thumbnails/set";
export const YOUTUBE_TOKEN = "POST https://oauth2.googleapis.com/token";

/** What a video was sent with. */
interface VideoMetadata {
  snippet: Record<string, unknown>;
  status: Record<string, unknown>;
}

export interface FakeYouTube {
  routes: Routes;
  /** Videos made, in order. */
  videos: { id: string; metadata: VideoMetadata; sizeBytes: number }[];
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
    videos: [],
    thumbnails: [],
    processingCheckCount: 1,
    channels: defaultChannels(),
    revokeSignIn: (n) => revokedSignIns.add(n),
    reset: () => {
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
    [YOUTUBE_INSERT]: async (request) => {
      if (!isAuthorized(request)) return googleError(401, "authError", "Invalid Credentials");
      // multipart/related: the JSON details, then the video.
      const boundary = /boundary=([^;]+)/.exec(request.headers.get("content-type") ?? "")?.[1] ?? "";
      const [details, video] = Buffer.from(await request.arrayBuffer())
        .toString("latin1")
        .split(`--${boundary}`)
        .slice(1, 3)
        .map((part: string) => part.slice(part.indexOf("\r\n\r\n") + 4, -2));
      if (details === undefined || video === undefined) return googleError(400, "badContent", "Not a multipart upload.");
      const metadata = JSON.parse(details) as VideoMetadata;
      const id = `vid${nextId++}`;
      fake.videos.push({ id, metadata, sizeBytes: video.length });
      return Response.json({ id, ...metadata });
    },
    [YOUTUBE_PROCESSING_CHECK]: (request) => {
      if (!isAuthorized(request)) return googleError(401, "authError", "Invalid Credentials");
      const id = new URL(request.url).searchParams.get("id") ?? "";
      const checks = (checksById.get(id) ?? 0) + 1;
      checksById.set(id, checks);
      const processingStatus = checks > fake.processingCheckCount ? "succeeded" : "processing";
      return Response.json({ items: fake.videos.some((v) => v.id === id) ? [{ id, processingDetails: { processingStatus } }] : [] });
    },
    [YOUTUBE_SET_THUMBNAIL]: async (request) => {
      if (!isAuthorized(request)) return googleError(401, "authError", "Invalid Credentials");
      const videoId = new URL(request.url).searchParams.get("videoId") ?? "";
      fake.thumbnails.push({ videoId, sizeBytes: (await request.arrayBuffer()).byteLength });
      return Response.json({ items: [{ default: { url: `https://i.ytimg.com/vi/${videoId}/default.jpg` } }] });
    },
  };
  return fake;
}
