// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Every Post, newest first (design: Posts). */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { PostSummary } from "../../shared/api";
import type { PostStatus } from "../../shared/domain";
import { ApiRequestError, callApi } from "../api";
import { MediaTile } from "../components/media-tile";
import { POST_FILTERS, PostStatusPill } from "../components/post-status";
import { ConnectorMark } from "../components/connector-mark";
import { buttonClass, Notice, PageTitle } from "../components/ui";
import { formatWhen, summarizeText } from "../format";
import { useBootstrap } from "../session";

/** Posts shown per page. */
const PAGE_SIZE = 20;

/** The Posts page. */
export function PostsPage() {
  const { bootstrap } = useBootstrap();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = (searchParams.get("status") as PostStatus | null) ?? null;
  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  async function load(cursor: string | null) {
    setIsLoading(true);
    try {
      const page = await callApi("GET /api/posts", { query: { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}), limit: PAGE_SIZE } });
      setPosts((current) => (cursor ? [...current, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      setError(null);
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "yt-mcp couldn't be reached.");
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    void load(null);
    // Reload from the top whenever the filter changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const { timezone } = bootstrap.settings;
  const nameOf = (connectorId: string) => bootstrap.connectors.find((p) => p.id === connectorId)?.name ?? connectorId;
  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-5 px-6 pt-8 pb-14">
      <PageTitle
        title="Posts"
        action={
          <Link to="/compose" className={`${buttonClass("primary")} px-4.5`}>
            New post
          </Link>
        }
      />
      <div role="tablist" aria-label="Filter posts" className="flex flex-wrap gap-1.5">
        {POST_FILTERS.map((filter) => {
          const isOn = filter.status === status;
          return (
            <button
              key={filter.label}
              type="button"
              role="tab"
              aria-selected={isOn}
              onClick={() => setSearchParams(filter.status ? { status: filter.status } : {})}
              className={`min-h-11 cursor-pointer rounded-full border px-4 text-sm font-semibold ${isOn ? "bg-soft text-accent border-accent" : "bg-panel text-text border-line"}`}
            >
              {filter.label}
            </button>
          );
        })}
      </div>
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
      {!isLoading && posts.length === 0 && !error ? (
        <Notice tone="info">
          {status ? "No posts here." : "No posts yet."} <Link to="/compose">Write one</Link>.
        </Notice>
      ) : null}
      {posts.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="bg-panel border-line w-full min-w-[720px] border-separate border-spacing-0 overflow-clip rounded-[14px] border text-sm">
            <thead>
              <tr className="text-muted text-left text-xs font-semibold tracking-wide uppercase">
                <th scope="col" className="w-[46%] px-4 py-3">Post</th>
                <th scope="col" className="px-4 py-3">When</th>
                <th scope="col" className="px-4 py-3">Accounts</th>
                <th scope="col" className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => {
                const when = post.publishedAt ?? post.scheduledAt ?? post.createdAt;
                const postponed = post.deliveries.find((d) => d.status === "postponed");
                return (
                  <tr key={post.id}>
                    <th scope="row" className="border-line border-t px-4 py-3 text-left font-normal">
                      <Link to={post.status === "draft" ? `/posts/${post.id}/edit` : `/posts/${post.id}`} className="text-text flex items-center gap-3 no-underline">
                        {post.mediaIds.length > 0 ? (
                          <MediaTile media={{ kind: "image", thumbnailUrl: post.thumbnailUrls[0] ?? null, filename: "" }} size={44} />
                        ) : null}
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <b className="font-semibold">{summarizeText(post.text) || (post.mediaIds.length ? "Media only" : "Untitled draft")}</b>
                          <span className="text-muted text-[13px]">
                            {post.mediaIds.length === 0 ? "Text only" : `${post.mediaIds.length} file${post.mediaIds.length === 1 ? "" : "s"}`}
                            {post.mediaDeletedAt ? " · files deleted, linked to the posts" : ""}
                          </span>
                        </span>
                      </Link>
                    </th>
                    <td className="border-line border-t px-4 py-3">{post.status === "draft" ? "Not scheduled" : formatWhen(when, timezone)}</td>
                    <td className="border-line border-t px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {post.deliveries.map((d) => (
                          <span key={d.id} title={nameOf(d.connectorId)}>
                            <ConnectorMark connectorId={d.connectorId} name={nameOf(d.connectorId)} size={26} />
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="border-line border-t px-4 py-3">
                      <PostStatusPill
                        status={post.status}
                        publishedCount={post.deliveries.filter((d) => d.status === "published").length}
                        totalCount={post.deliveries.length}
                        waitingFor={postponed ? nameOf(postponed.connectorId) : null}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {nextCursor ? (
        <div className="flex justify-center">
          <button type="button" className={buttonClass()} disabled={isLoading} onClick={() => void load(nextCursor)}>
            Show older posts
          </button>
        </div>
      ) : null}
    </div>
  );
}
