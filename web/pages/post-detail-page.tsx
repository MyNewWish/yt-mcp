// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** One Post: where it went, what happened, and its history (design: PostDetail). */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { PostDetail } from "../../shared/api";
import type { Delivery, DeliveryId, PostId } from "../../shared/domain";
import { callApi, readFormError, useApi } from "../api";
import { BackLinkPage } from "../components/back-link-page";
import { MediaTile } from "../components/media-tile";
import { DeliveryStatusPill } from "../components/post-status";
import { buttonClass, Card, Notice, Pill } from "../components/ui";
import { formatTime, formatWhen, summarizeText } from "../format";
import { describeMediaCount, fillMissingThumbnail } from "../media";
import { useBootstrap } from "../session";

/** How often the page checks on a Post that is still posting. */
const REFRESH_MS = 3000;

/** The post detail page. */
export function PostDetailPage() {
  const postId = (useParams().postId ?? "") as PostId;
  const detail = useApi("GET /api/posts/:postId", { params: { postId } }, postId);
  const isPosting = detail.data?.post.status === "publishing";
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
    if (!isPosting) return;
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [isPosting, reload]);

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

function PostView({ detail, onChange }: { detail: PostDetail; onChange: () => void }) {
  const { bootstrap } = useBootstrap();
  const navigate = useNavigate();
  const { post, deliveries, events } = detail;
  const [retryError, setRetryError] = useState<string | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const retryableCount = deliveries.filter((d) => d.status === "failed" && !d.retryBlock).length;

  /** One attempt for the given failed Deliveries, or every failed one. */
  async function retry(deliveryIds?: DeliveryId[]) {
    setRetryError(null);
    setIsRetrying(true);
    try {
      await callApi("POST /api/posts/:postId/retry", { params: { postId: post.id }, body: deliveryIds ? { deliveryIds } : {} });
    } catch (caught) {
      setRetryError(readFormError(caught).message);
    } finally {
      setIsRetrying(false);
      onChange();
    }
  }
  const { timezone } = bootstrap.settings;
  const publishedCount = deliveries.filter((d) => d.status === "published").length;
  const headline =
    post.status === "publishing"
      ? `Posting now · ${publishedCount} of ${deliveries.length} accounts so far`
      : post.status === "scheduled" && post.scheduledAt
        ? `Scheduled for ${formatWhen(post.scheduledAt, timezone)} · ${deliveries.length} account${deliveries.length === 1 ? "" : "s"}`
        : post.status === "draft"
          ? "Draft · not scheduled"
          : post.publishedAt
        ? `Posted ${formatWhen(post.publishedAt, timezone).replace(/^Today,/, "today at").replace(/^Yesterday,/, "yesterday at")} · ${publishedCount} of ${deliveries.length} accounts`
        : `Created ${formatWhen(post.createdAt, timezone)}`;

  async function duplicate() {
    const isMediaGone = detail.media.some((m) => m.deletedAt !== null);
    if (isMediaGone && !window.confirm("The files were deleted from yt-mcp after posting. Make a draft with the text and accounts only? You can attach the files again.")) return;
    const copy = await callApi("POST /api/posts/:postId/duplicate", { params: { postId: post.id }, body: { shouldCopyMedia: !isMediaGone } });
    await navigate(`/posts/${copy.post.id}/edit`);
  }

  async function remove() {
    const isLive = publishedCount > 0;
    const question = isLive ? "Delete this post from yt-mcp? It stays on the networks where it was posted." : "Delete this post?";
    if (!window.confirm(question)) return;
    await callApi("DELETE /api/posts/:postId", { params: { postId: post.id } });
    await navigate("/posts");
  }

  return (
    <Page>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-display text-[28px] font-bold">{summarizeText(post.text) || "Untitled draft"}</h1>
          <span className="text-muted text-[15px]">{headline}</span>
        </div>
        <div className="flex gap-2">
          {post.status === "draft" || post.status === "scheduled" ? (
            <Link to={`/posts/${post.id}/edit`} className={buttonClass()}>
              Edit
            </Link>
          ) : null}
          <button type="button" className={buttonClass()} onClick={() => void duplicate()}>
            Duplicate
          </button>
          <button type="button" className={buttonClass("danger")} onClick={() => void remove()}>
            Delete
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold">Deliveries</h2>
              {retryableCount > 1 ? (
                <button type="button" className={buttonClass()} disabled={isRetrying} onClick={() => void retry()}>
                  Retry all failed
                </button>
              ) : null}
            </div>
            {retryError ? (
              <Notice tone="bad" role="alert">
                {retryError}
              </Notice>
            ) : null}
            <div className="flex flex-col">
              {deliveries.map((delivery) => (
                <DeliveryLine key={delivery.id} delivery={delivery} isRetrying={isRetrying} onRetry={() => void retry([delivery.id])} />
              ))}
            </div>
          </Card>
          <Card>
            <h2 className="font-display text-lg font-bold">Content</h2>
            {post.text ? <p className="m-0 text-[15px] leading-relaxed whitespace-pre-wrap">{post.text}</p> : null}
            {detail.media.length > 0 ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap gap-2">
                  {detail.media.map((item) => (
                    <MediaTile key={item.id} media={item} size={88} />
                  ))}
                </div>
                <span className="text-muted text-[13px]">
                  {describeMediaCount(detail.media)} ·{" "}
                  {post.mediaDeletedAt || detail.media.every((m) => m.deletedAt)
                    ? "deleted from yt-mcp after posting; the posts above link to the copies"
                    : "kept until every account has the post, then deleted"}
                </span>
              </div>
            ) : null}
          </Card>
        </div>
        <aside className="flex-[1_1_280px]">
          <Card>
            <h2 className="font-display text-lg font-bold">History</h2>
            <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm leading-normal">
              {[...events].reverse().map((event, index) => (
                <li key={index}>
                  <b>{formatTime(event.createdAt, timezone)}</b> {event.message ?? event.type}
                </li>
              ))}
            </ol>
          </Card>
        </aside>
      </div>
    </Page>
  );
}

function DeliveryLine({ delivery, isRetrying, onRetry }: { delivery: Delivery; isRetrying: boolean; onRetry: () => void }) {
  const { bootstrap } = useBootstrap();
  const { timezone } = bootstrap.settings;
  const connector = bootstrap.connectors.find((p) => p.id === delivery.connectorId);
  const account = bootstrap.accounts.find((a) => a.id === delivery.accountId);
  const name = connector?.name ?? delivery.connectorId;
  const isMediaGone = delivery.status === "failed" && delivery.retryBlock === "media_deleted";
  const line = isMediaGone
    ? "Can't retry"
    : delivery.status === "published"
      ? `Posted ${formatTime(delivery.updatedAt, timezone)}`
      : delivery.status === "failed"
        ? delivery.retryBlock === "needs_reconnect"
          ? "Can't retry yet"
          : delivery.autoRetryCount > 0
            ? `Failed after ${delivery.autoRetryCount} automatic ${delivery.autoRetryCount === 1 ? "try" : "tries"}`
            : "Failed"
        : delivery.status === "pending" && delivery.error
          ? `Failed; trying again at ${formatTime(delivery.runAt, timezone)}`
        : delivery.status === "postponed"
          ? (delivery.postponedReason ?? "Waiting for a limit to reset")
          : delivery.status === "running"
            ? "Posting now"
            : "Waiting to start";
  return (
    <div className="border-line flex flex-wrap items-center gap-x-4 gap-y-2 border-t py-3.5 first:border-t-0 first:pt-0">
      <span className="flex flex-[1_1_220px] flex-col gap-0.5">
        <b>
          {name} · {account?.label ?? "Disconnected account"}
        </b>
        <span className="text-muted text-[13px]">{line}</span>
      </span>
      {isMediaGone ? <Pill tone="warn">Media deleted</Pill> : <DeliveryStatusPill status={delivery.status} />}
      {delivery.status === "published" && delivery.url ? (
        <a href={delivery.url} target="_blank" rel="noreferrer" className="text-accent text-sm font-semibold">
          View on {name} ↗
        </a>
      ) : null}
      {delivery.status === "failed" && delivery.error ? (
        <div className="flex basis-full flex-wrap items-center gap-3">
          <span className="text-muted flex-[1_1_300px] text-sm">
            {isMediaGone ? (
              "The files were deleted from yt-mcp after the other accounts posted it. Duplicate the post and add the files again."
            ) : (
              <>
                {name} said: <i>“{delivery.error.message}”</i>
              </>
            )}
          </span>
          {delivery.retryBlock === "needs_reconnect" ? (
            <Link to={`/connectors/${delivery.connectorId}`} className={buttonClass()}>
              Reconnect
            </Link>
          ) : !delivery.retryBlock ? (
            <button type="button" className={buttonClass()} disabled={isRetrying} onClick={onRetry}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
