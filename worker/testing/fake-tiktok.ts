// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A fake TikTok: the login, creator info, Direct Post init, chunk uploads, and a status that turns to
 * PUBLISH_COMPLETE once every byte arrived.
 */
import type { Routes } from "./provider-contract";

export const TIKTOK_API = "https://open.tiktokapis.com/v2";
export const TIKTOK_INIT = `POST ${TIKTOK_API}/post/publish/video/init/`;
export const TIKTOK_UPLOAD = "PUT https://open-upload.tiktokapis.com/video/";
export const TIKTOK_OPEN_ID = "-000AbCdEfGhIjKlMn";

/** An upload the fake holds. */
interface FakeUpload {
  sizeBytes: number;
  receivedBytes: number;
  postInfo: Record<string, unknown>;
}

/** The fake: its routes, what it holds, and the creator's settings. */
export interface FakeTikTok {
  routes: Routes;
  uploads: Map<string, FakeUpload>;
  /** Uploads that finished: TikTok published them. */
  published: FakeUpload[];
  creator: { privacy_level_options: string[]; comment_disabled: boolean; duet_disabled: boolean; stitch_disabled: boolean; max_video_post_duration_sec: number };
  reset(): void;
}

const ok = (data: unknown) => Response.json({ data, error: { code: "ok", message: "", log_id: "log" } });

export function createFakeTikTok(): FakeTikTok {
  let nextId = 1;
  const defaultCreator = () => ({
    privacy_level_options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
    comment_disabled: false,
    duet_disabled: false,
    stitch_disabled: true,
    max_video_post_duration_sec: 600,
  });
  const fake: FakeTikTok = {
    routes: {},
    uploads: new Map(),
    published: [],
    creator: defaultCreator(),
    reset: () => {
      fake.uploads.clear();
      fake.published.length = 0;
      fake.creator = defaultCreator();
    },
  };
  fake.routes = {
    [`POST ${TIKTOK_API}/oauth/token/`]: async (request) => {
      const form = new URLSearchParams(await request.text());
      if (!form.get("client_secret")) return Response.json({ error: "invalid_client", error_description: "Client secret is missing" }, { status: 400 });
      if (form.get("grant_type") === "authorization_code" && !form.get("code_verifier")) {
        return Response.json({ error: "invalid_request", error_description: "Code verifier is missing" }, { status: 400 });
      }
      return Response.json({ open_id: TIKTOK_OPEN_ID, access_token: "act.tt", expires_in: 86_400, refresh_token: "rft.tt", refresh_expires_in: 31_536_000, scope: "user.info.basic,video.publish,video.upload", token_type: "Bearer" });
    },
    [`GET ${TIKTOK_API}/user/info/`]: () => ok({ user: { open_id: TIKTOK_OPEN_ID, display_name: "Rye & Co", username: "ryeandco", avatar_url: "https://p16.tiktokcdn.com/a.jpg" } }),
    [`POST ${TIKTOK_API}/post/publish/creator_info/query/`]: () => ok({ creator_nickname: "Rye & Co", creator_username: "ryeandco", ...fake.creator }),
    [TIKTOK_INIT]: async (request) => {
      const body = (await request.json()) as { post_info: Record<string, unknown>; source_info: { video_size: number } };
      const publishId = `v_pub_file~v2-1.${nextId++}`;
      fake.uploads.set(publishId, { sizeBytes: body.source_info.video_size, receivedBytes: 0, postInfo: body.post_info });
      return ok({ publish_id: publishId, upload_url: `https://open-upload.tiktokapis.com/video/?upload_id=${encodeURIComponent(publishId)}&upload_token=t` });
    },
    [TIKTOK_UPLOAD]: async (request) => {
      const upload = fake.uploads.get(new URL(request.url).searchParams.get("upload_id") ?? "");
      const [, , end, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(request.headers.get("content-range") ?? "") ?? [];
      if (!upload || Number(total) !== upload.sizeBytes) return new Response("bad range", { status: 400 });
      upload.receivedBytes = Math.max(upload.receivedBytes, Number(end) + 1);
      const isComplete = upload.receivedBytes >= upload.sizeBytes;
      if (isComplete && !fake.published.includes(upload)) fake.published.push(upload);
      return new Response(null, { status: isComplete ? 201 : 206 });
    },
    [`POST ${TIKTOK_API}/post/publish/status/fetch/`]: async (request) => {
      const { publish_id: publishId } = (await request.json()) as { publish_id: string };
      const upload = fake.uploads.get(publishId);
      if (!upload) return Response.json({ error: { code: "invalid_publish_id", message: "Unknown publish id" } }, { status: 400 });
      if (upload.receivedBytes < upload.sizeBytes) return ok({ status: "PROCESSING_UPLOAD" });
      return ok({ status: "PUBLISH_COMPLETE", publicaly_available_post_id: [String(7_400_000_000_000_000_000n + BigInt(fake.published.indexOf(upload) + 1))] });
    },
  };
  return fake;
}
