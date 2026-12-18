// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { Link } from "react-router";
import type { Notification } from "../../shared/domain";
import { callApi, useApi } from "../api";
import { buttonClass, Card, Notice } from "../components/ui";
import { formatWhen } from "../format";
import { useBootstrap } from "../session";

/** Failures and logins that need attention, newest first. */
export function NotificationsPage() {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const list = useApi("GET /api/notifications", {});
  const items = list.data?.items ?? [];
  const unreadCount = items.filter((n) => n.readAt === null).length;

  async function markRead(ids: Notification["id"][] | "all") {
    await callApi("POST /api/notifications/mark-read", { body: { ids } });
    list.reload();
    reloadBootstrap();
  }

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-display text-[28px] font-bold">Notifications</h1>
          <span className="text-muted text-[15px]">Posts that failed for good and accounts that need reconnecting.</span>
        </div>
        {unreadCount > 0 ? (
          <button type="button" className={buttonClass()} onClick={() => void markRead("all")}>
            Mark all as read
          </button>
        ) : null}
      </div>
      {list.error ? (
        <Notice tone="bad" role="alert">
          {list.error.message}
        </Notice>
      ) : null}
      <Card>
        {list.data && items.length === 0 ? <p className="text-muted m-0 text-sm">Nothing needs your attention.</p> : null}
        {items.map((item) => (
          <div key={item.id} className="border-line flex flex-wrap items-start gap-x-4 gap-y-2 border-t py-3.5 first:border-t-0 first:pt-0">
            <span aria-hidden="true" className={`mt-1.5 size-2 flex-none rounded-full ${item.readAt === null ? "bg-accent" : "bg-transparent"}`} />
            <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1">
              <b className="font-semibold">{item.message}</b>
              {item.suggestion ? <span className="text-muted text-sm">{item.suggestion}</span> : null}
              <span className="text-muted text-[13px]">
                {formatWhen(item.createdAt, bootstrap.settings.timezone)}
                {item.emailedAt ? " · emailed" : ""}
              </span>
            </div>
            <div className="flex gap-2">
              {item.postId ? (
                <Link to={`/posts/${item.postId}`} className={buttonClass()} onClick={() => void (item.readAt === null && markRead([item.id]))}>
                  Open post
                </Link>
              ) : item.kind === "account_needs_reconnect" ? (
                <Link to="/accounts" className={buttonClass()} onClick={() => void (item.readAt === null && markRead([item.id]))}>
                  Open accounts
                </Link>
              ) : null}
              {item.readAt === null ? (
                <button type="button" className={buttonClass()} onClick={() => void markRead([item.id])}>
                  Mark read
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
