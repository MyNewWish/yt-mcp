// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** One Post: what was sent to YouTube, what happened, and its history (design: PostDetail). */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { PostDetail } from "../../shared/api";
import { FIELD_KEYS, type JsonValue, type PostEventType, type PostId, type RetryBlock } from "../../shared/domain";
import { callApi, readFormError, useApi } from "../api";
import { BackLinkPage } from "../components/back-link-page";
import { listOptions } from "../components/connector-options";
import { MediaTile } from "../components/media-tile";
import { PostStatusPill } from "../components/post-status";
import { buttonClass, Card, Notice } from "../components/ui";
import { formatTime, formatWhen } from "../format";
import { fillMissingThumbnail } from "../media";
import { useBootstrap } from "../session";

/** How often the page checks on a Post that is still uploading. */
const REFRESH_MS = 3000;

/** Why Try again is disabled, in plain words. */
const RETRY_BLOCK_REASONS: Record<RetryBlock, string> = {
  needs_reconnect: "The channel must be reconnected before this can be tried again.",
  media_deleted: "The video was deleted from yt-mcp. Upload it again and post it anew.",
  connector_app_missing: "The YouTube Connector App isn't set up. Set it up, then try again.",
};

/** Timeline entries, in plain words. */
const EVENT_LABELS: Record<PostEventType, string> = {
  created: "Posted by an AI client",
  other_sign_in: "Trying another sign-in for this channel",
  manual_retry: "Tried again from the dashboard",
  done: "Uploaded to YouTube",
  failed: "Failed",
  media_deleted: "Video deleted from yt-mcp",
};

/** The post detail page. */
export function PostDetailPage() {
  const postId = (useParams().postId ?? "") as PostId;
  const detail = useApi("GET /api/posts/:postId", { params: { postId } }, postId);
  const isUploading = detail.data?.post.status === "uploading";
  const reload = detail.reload;
  const missingThumbnailIds = detail.data?.media.filter((m) => !m.thumbnailUrl && m.url).map((m) => m.id).join(",") ?? "";
  // Media uploaded through MCP has no thumbnail yet: make it here, while the file still exists.
  useEffect(() => {
    if (!missingThumbnailIds || !detail.data) return;
    void Promise.all(detail.data.media.map(fillMissingThumbnail)).then((results) => {
      if (results.some(Boolean)) reload();
    });
    // Only when the set of files without a thumbnail changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingThumbnailIds]);
  useEffect(() => {
    if (!isUploading) return;
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [isUploading, reload]);

  if (detail.error) {
    return (
      <Page>
        <Notice tone="bad" role="alert">
          {detail.error.code === "not_found" ? "This post doesn't exist anymore." : detail.error.message}
        </Notice>
      </Page>
    );
  }
  if (!detail.data) return null;
  return <PostView detail={detail.data} onChange={reload} />;
}

function Page({ children }: { children: ReactNode }) {
  return (
    <BackLinkPage to="/posts" label="Posts">
      {children}
    </BackLinkPage>
  );
}

/** A sent field's value in words, using the Connector's choice labels. */
function describeValue(value: JsonValue | undefined, labels: Record<string, string> | undefined, format?: string): string {
  if (value === undefined || value === null || value === "") return "Not set";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (format === "date-time" && typeof value === "string") return new Date(value).toLocaleString();
  if (typeof value === "string") return labels?.[value] ?? value;
  return JSON.stringify(value);
}

function PostView({ detail, onChange }: { detail: PostDetail; onChange: () => void }) {
  const { bootstrap } = useBootstrap();
  const navigate = useNavigate();
  const { post, events } = detail;
  const [retryError, setRetryError] = useState<string | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const { timezone } = bootstrap.settings;
  const options = Object.fromEntries(listOptions(bootstrap.connectors.find((c) => c.id === post.connectorId)?.optionsSchema ?? {}));
  const video = detail.media.find((m) => m.id === post.mediaId);
  const thumbnail = detail.media.find((m) => m.id !== post.mediaId);
  const isVideoDeleted = Boolean(post.mediaDeletedAt ?? video?.deletedAt);

  async function retry() {
    setRetryError(null);
    setIsRetrying(true);
    try {
      await callApi("POST /api/posts/:postId/retry", { params: { postId: post.id } });
    } catch (caught) {
      setRetryError(readFormError(caught).message);
    } finally {
      setIsRetrying(false);
      onChange();
    }
  }

  async function remove() {
    const question = post.status === "done" ? "Delete this post from yt-mcp? The video stays on YouTube." : "Delete this post?";
    if (!window.confirm(question)) return;
    await callApi("DELETE /api/posts/:postId", { params: { postId: post.id } });
    await navigate("/posts");
  }

  async function deleteVideo() {
    if (!window.confirm("Delete this post's video from yt-mcp? The post stays, but it can't be retried.")) return;
    await callApi("DELETE /api/posts/:postId/media", { params: { postId: post.id } });
    onChange();
  }

  const headline =
    post.status === "done" && post.publishedAt
      ? `Posted ${formatWhen(post.publishedAt, timezone)}`
      : post.status === "uploading"
        ? "Uploading to YouTube now"
        : "Failed";

  return (
    <Page>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-display text-[28px] font-bold">{post.title}</h1>
          <span className="text-muted text-[15px]">
            {post.channelLabel ?? "Disconnected channel"} · {headline}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PostStatusPill status={post.status} />
          {post.status === "done" && post.url ? (
            <a href={post.url} target="_blank" rel="noreferrer" className={buttonClass()}>
              View on YouTube ↗
            </a>
          ) : null}
          <button type="button" className={buttonClass("danger")} onClick={() => void remove()}>
            Delete
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
          {post.status === "failed" ? (
            <Card>
              <h2 className="font-display text-lg font-bold">What went wrong</h2>
              {post.error ? (
                <p className="m-0 text-sm">
                  YouTube said: <i>“{post.error.message}”</i>
                </p>
              ) : null}
              {post.retryBlock ? <p className="text-muted m-0 text-sm">{RETRY_BLOCK_REASONS[post.retryBlock]}</p> : null}
              {retryError ? (
                <Notice tone="bad" role="alert">
                  {retryError}
                </Notice>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass("primary")} disabled={isRetrying || post.retryBlock !== null} onClick={() => void retry()}>
                  Try again
                </button>
                {post.retryBlock === "needs_reconnect" || post.retryBlock === "connector_app_missing" ? (
                  <Link to={`/connectors/${post.connectorId}`} className={buttonClass()}>
                    {post.retryBlock === "needs_reconnect" ? "Reconnect" : "Set up YouTube"}
                  </Link>
                ) : null}
              </div>
            </Card>
          ) : null}
          <Card>
            <h2 className="font-display text-lg font-bold">Sent to YouTube</h2>
            <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-2.5 text-sm">
              {FIELD_KEYS.filter((key) => key !== "thumbnailMediaId").map((key) => (
                <div key={key} className="contents">
                  <dt className="text-muted font-semibold">{options[key]?.title ?? (key === "description" ? "Description" : key)}</dt>
                  <dd className="m-0 whitespace-pre-wrap">{describeValue(post.fields[key], options[key]?.["x-labels"], options[key]?.format)}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <Card>
            <h2 className="font-display text-lg font-bold">Media</h2>
            <div className="flex flex-wrap gap-4">
              {video ? (
                <div className="flex flex-col gap-1.5">
                  <MediaTile media={video} size={88} />
                  <span className="text-muted text-[13px]">Video · {video.filename}</span>
                </div>
              ) : null}
              {thumbnail ? (
                <div className="flex flex-col gap-1.5">
                  <MediaTile media={thumbnail} size={88} />
                  <span className="text-muted text-[13px]">Thumbnail · {thumbnail.filename}</span>
                </div>
              ) : null}
            </div>
            {isVideoDeleted ? (
              <span className="text-muted text-[13px]">
                The video was deleted from yt-mcp{post.mediaDeletedAt ? ` ${formatWhen(post.mediaDeletedAt, timezone)}` : ""}.
              </span>
            ) : post.status === "failed" ? (
              <button type="button" className={`${buttonClass()} self-start`} onClick={() => void deleteVideo()}>
                Delete the video from yt-mcp
              </button>
            ) : null}
          </Card>
        </div>
        <aside className="flex-[1_1_280px]">
          <Card>
            <h2 className="font-display text-lg font-bold">History</h2>
            <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm leading-normal">
              {[...events].reverse().map((event, index) => (
                <li key={index}>
                  <b>{formatTime(event.createdAt, timezone)}</b> {EVENT_LABELS[event.type]}
                  {event.message ? `: ${event.message}` : ""}
                </li>
              ))}
            </ol>
          </Card>
        </aside>
      </div>
    </Page>
  );
}
