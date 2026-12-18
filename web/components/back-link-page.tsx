// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { ReactNode } from "react";
import { Link } from "react-router";

/** A page that starts with a "← Back" link, as the detail pages in the design do. */
export function BackLinkPage({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-5 px-6 pt-7 pb-14">
      <Link to={to} className="text-accent self-start text-sm font-semibold no-underline">
        ← {label}
      </Link>
      {children}
    </div>
  );
}
