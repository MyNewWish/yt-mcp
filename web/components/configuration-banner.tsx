// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The dashboard banner listing configuration warnings, for signed-in users only. */
import { useState } from "react";
import type { ConfigurationProblem } from "../../shared/api";
import { SOURCE_REPO_URL } from "./footer";
import { Code, Notice } from "./ui";

/** Lists warnings until dismissed; dismissing lasts for this visit only, so an unfixed problem comes back. */
export function ConfigurationBanner({ problems }: { problems: ConfigurationProblem[] }) {
  const [isDismissed, setIsDismissed] = useState(false);
  const warnings = problems.filter((problem) => problem.severity === "warning");
  if (isDismissed || warnings.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-[1160px] px-6 pt-6">
      <Notice tone="warn" role="status">
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <b>yt-mcp's configuration needs attention</b>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {warnings.map((problem) => (
                <li key={`${problem.variable} ${problem.message}`}>
                  <Code>{problem.variable}</Code>: {problem.message} {problem.fix}
                </li>
              ))}
            </ul>
            <a href={`${SOURCE_REPO_URL}#configuration`}>Every variable, explained</a>
          </div>
          <button type="button" className="min-h-11 shrink-0 cursor-pointer font-semibold" onClick={() => setIsDismissed(true)}>
            Dismiss
          </button>
        </div>
      </Notice>
    </div>
  );
}
