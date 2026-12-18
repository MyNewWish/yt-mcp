// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Where the source code lives. AGPL section 13: a network service offers its source to its users. */
export const SOURCE_REPO_URL = "https://github.com/MyNewWish/fanout";

/** The owner, licence and source link, at the bottom of every screen. */
export function Footer() {
  return (
    <footer className="border-line text-muted flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t px-6 py-4 text-[13px]">
      <span>
        © 2026{" "}
        <a href="https://mynewwish.com" className="text-text font-semibold no-underline">
          MyNewWish LLC
        </a>{" "}
        · Licensed under AGPL-3.0
      </span>
      <a href={SOURCE_REPO_URL} className="text-text inline-flex min-h-11 items-center gap-2 font-semibold no-underline">
        <GitHubIcon />
        Source code
      </a>
    </footer>
  );
}

/** The GitHub mark, in the text colour. */
export function GitHubIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.2-.3-4.6-1.1-4.6-5a3.9 3.9 0 0 1 1-2.7 3.6 3.6 0 0 1 .1-2.7s.8-.3 2.7 1a9.4 9.4 0 0 1 5 0c1.9-1.3 2.7-1 2.7-1 .5 1.4.2 2.4.1 2.7a3.9 3.9 0 0 1 1 2.7c0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2"
      />
    </svg>
  );
}
