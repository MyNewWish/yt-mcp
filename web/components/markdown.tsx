// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The small Markdown that guide steps use: paragraphs, "- " lists, **bold**, `code` and [links](https://…).
 * Built as React elements, never as HTML, so guide text can't inject markup.
 */
import type { ReactNode } from "react";
import { Code } from "./ui";

const INLINE_PATTERN = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const key = match.index;
    if (match[1] !== undefined) nodes.push(<b key={key}>{match[1]}</b>);
    else if (match[2] !== undefined) nodes.push(<Code key={key}>{match[2]}</Code>);
    else
      nodes.push(
        <a key={key} href={match[4]} target="_blank" rel="noreferrer">
          {match[3]}
        </a>,
      );
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Renders guide Markdown. */
export function Markdown({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, index) => {
        const lines = block.split("\n");
        if (lines.every((line) => line.startsWith("- "))) {
          return (
            <ul key={index} className="m-0 flex list-disc flex-col gap-1 pl-5 text-[15px] leading-relaxed">
              {lines.map((line, i) => (
                <li key={i}>{renderInline(line.slice(2))}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index} className="m-0 text-[15px] leading-relaxed">
            {renderInline(lines.join(" "))}
          </p>
        );
      })}
    </>
  );
}
