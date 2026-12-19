// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The top bar on every screen (approved design, "Component · Navigation"). */
import { Link, NavLink } from "react-router";
import { callApi } from "../api";
import { GitHubIcon, SOURCE_REPO_URL } from "./footer";
import { Logo } from "./ui";

const LINKS = [
  { to: "/posts", label: "Posts" },
  { to: "/post", label: "Post a video" },
  { to: "/channels", label: "Channels" },
  { to: "/connectors", label: "Connectors" },
  { to: "/activity", label: "Activity" },
  { to: "/settings", label: "Settings" },
];

/** The navigation bar; with no sign-in (email null) it has no Sign out. */
export function Nav({ email, unreadCount }: { email: string | null; unreadCount: number }) {
  return (
    <nav aria-label="Main" className="bg-panel border-line flex min-h-[52px] flex-wrap items-center gap-x-5 gap-y-2 border-b px-6 py-2.5">
      <Link to="/posts" className="no-underline">
        <Logo size={24} />
      </Link>
      <div className="flex flex-auto flex-wrap gap-1">
        {LINKS.map((link) => (
          <NavLink
            key={link.to}
            to={link.to}
            className={({ isActive }) =>
              `inline-flex min-h-11 items-center rounded-[10px] px-3.5 text-sm font-semibold no-underline ${isActive ? "bg-soft text-accent" : "text-muted"}`
            }
          >
            {link.label}
          </NavLink>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <a href={SOURCE_REPO_URL} aria-label="Source code on GitHub" className="text-text inline-flex h-11 w-11 items-center justify-center rounded-[10px]">
          <GitHubIcon size={20} />
        </a>
        <Link
          to="/notifications"
          aria-label={unreadCount > 0 ? `${unreadCount} unread notifications` : "Notifications"}
          className="text-text relative inline-flex h-11 w-11 items-center justify-center rounded-[10px]"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
            <path d="M10 20a2 2 0 0 0 4 0" />
          </svg>
          {unreadCount > 0 ? (
            <span className="bg-bad absolute top-1.5 right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full text-[11px] font-bold text-white">
              {unreadCount}
            </span>
          ) : null}
        </Link>
        {email ? (
          <>
            <span className="text-muted text-[13px]">{email}</span>
            <button
              type="button"
              className="text-muted inline-flex min-h-11 items-center rounded-[10px] px-3 text-sm font-semibold"
              // Reload whatever the answer: a failed sign-out still shows the right state after it.
              onClick={() => void callApi("POST /auth/sign-out").catch(() => null).then(() => window.location.assign("/"))}
            >
              Sign out
            </button>
          </>
        ) : null}
      </div>
    </nav>
  );
}
