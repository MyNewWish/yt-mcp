// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Every Post, newest first (design: Posts). */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { PostSummary } from "../../shared/api";
import type { ChannelId, PostStatus } from "../../shared/domain";
import { ApiRequestError, callApi } from "../api";
import { INPUT_CLASS } from "../components/field-input";
import { POST_FILTERS, PostStatusPill } from "../components/post-status";
import { buttonClass, Code, Notice, PageTitle } from "../components/ui";
import { formatWhen } from "../format";
import { useBootstrap } from "../session";

/** Posts shown per page. */
const PAGE_SIZE = 20;

/** The Posts page. */
export function PostsPage() {
  const { bootstrap } = useBootstrap();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = (searchParams.get("status") as PostStatus | null) ?? null;
  const channelId = (searchParams.get("channel") as ChannelId | null) ?? null;
  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  async function load(cursor: string | null) {
    setIsLoading(true);
    try {
      const query = { ...(status ? { status } : {}), ...(channelId ? { channelId } : {}), ...(cursor ? { cursor } : {}), limit: PAGE_SIZE };
      const page = await callApi("GET /api/posts", { query });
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
    // Reload from the top whenever a filter changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, channelId]);

  /** Sets one filter, keeping the other. */
  function setFilter(key: "status" | "channel", value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next);
  }

  const { timezone } = bootstrap.settings;
  const isFiltered = Boolean(status || channelId);
  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-5 px-6 pt-8 pb-14">
      <PageTitle
        title="Posts"
        lead="Every video posted to YouTube, by an AI client or from here, newest first."
        action={
          <Link to="/post" className={buttonClass("primary")}>
            Post a video
          </Link>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Filter posts by status" className="flex flex-wrap gap-1.5">
          {POST_FILTERS.map((filter) => {
            const isOn = filter.status === status;
            return (
              <button
                key={filter.label}
                type="button"
                role="tab"
                aria-selected={isOn}
                onClick={() => setFilter("status", filter.status)}
                className={`min-h-11 cursor-pointer rounded-full border px-4 text-sm font-semibold ${isOn ? "bg-soft text-accent border-accent" : "bg-panel text-text border-line"}`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          Channel
          <select className={`${INPUT_CLASS} w-auto`} value={channelId ?? ""} onChange={(e) => setFilter("channel", e.target.value || null)}>
            <option value="">All channels</option>
            {bootstrap.channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.label}
                {channel.isPaused ? " (paused)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      ) : null}
      {!isLoading && posts.length === 0 && !error ? (
        <Notice tone="info">
          {isFiltered ? (
            "No posts here."
          ) : (
            <>
              No posts yet. Posts appear here when an AI client posts a video with <Code>post_media</Code>, or when you <Link to="/post">post a video</Link>.
            </>
          )}
        </Notice>
      ) : null}
      {posts.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="bg-panel border-line w-full min-w-[720px] border-separate border-spacing-0 overflow-clip rounded-[14px] border text-sm">
            <thead>
              <tr className="text-muted text-left text-xs font-semibold tracking-wide uppercase">
                <th scope="col" className="w-[40%] px-4 py-3">Video</th>
                <th scope="col" className="px-4 py-3">Channel</th>
                <th scope="col" className="px-4 py-3">Created</th>
                <th scope="col" className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => (
                <tr key={post.id}>
                  <th scope="row" className="border-line border-t px-4 py-3 text-left font-normal">
                    <Link to={`/posts/${post.id}`} className="text-text font-semibold no-underline">
                      {post.title}
                    </Link>
                  </th>
                  <td className="border-line border-t px-4 py-3">{post.channelLabel ?? <span className="text-muted">Disconnected channel</span>}</td>
                  <td className="border-line border-t px-4 py-3">{formatWhen(post.createdAt, timezone)}</td>
                  <td className="border-line border-t px-4 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <PostStatusPill status={post.status} />
                      {post.status === "done" && post.url ? (
                        <a href={post.url} target="_blank" rel="noreferrer" className="text-accent text-[13px] font-semibold">
                          View on YouTube ↗
                        </a>
                      ) : null}
                      {post.status === "failed" && post.error ? <span className="text-bad text-[13px]">{post.error.message}</span> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {nextCursor ? (
        <div className="flex justify-center">
          <button type="button" className={buttonClass()} disabled={isLoading} onClick={() => void load(nextCursor)}>
            Load more
          </button>
        </div>
      ) : null}
    </div>
  );
}
