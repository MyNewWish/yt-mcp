// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Bluesky rich text: links, mentions and hashtags as facets with UTF-8 byte offsets. */
import { countText } from "../../../shared/count-text";

/** app.bsky.richtext.facet#tag: at most 64 graphemes and 640 bytes. https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/richtext/facet.json */
const MAX_TAG_GRAPHEMES = 64;
const MAX_TAG_BYTES = 640;
/** Handle lookups per post, so a post full of mentions can't make many calls. */
const MAX_MENTION_LOOKUPS = 10;

/** A found link, mention or tag; offsets are UTF-16 code units. */
interface Span {
  start: number;
  end: number;
  kind: "link" | "mention" | "tag";
  /** The URL, handle or tag. */
  value: string;
}

/** Drops trailing punctuation that isn't part of a URL, keeping balanced brackets. */
function trimUrl(url: string): string {
  let trimmed = url;
  for (;;) {
    const last = trimmed.at(-1);
    const count = (char: string) => trimmed.split(char).length - 1;
    if (last && ".,;:!?'\"".includes(last)) trimmed = trimmed.slice(0, -1);
    else if (last === ")" && count("(") < count(")")) trimmed = trimmed.slice(0, -1);
    else if (last === "]" && count("[") < count("]")) trimmed = trimmed.slice(0, -1);
    else return trimmed;
  }
}

function findSpans(text: string): Span[] {
  const spans: Span[] = [];
  const overlaps = (start: number, end: number) => spans.some((s) => start < s.end && end > s.start);
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/gi)) {
    const url = trimUrl(match[0]);
    if (url.length > "https://".length) spans.push({ start: match.index, end: match.index + url.length, kind: "link", value: url });
  }
  for (const match of text.matchAll(/(^|[\s(])@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)/gi)) {
    const handle = match[2] ?? "";
    const start = match.index + (match[1]?.length ?? 0);
    const end = start + 1 + handle.length;
    if (!overlaps(start, end)) spans.push({ start, end, kind: "mention", value: handle.toLowerCase() });
  }
  for (const match of text.matchAll(/(^|\s)#([^\d\s#][^\s#]*)/gu)) {
    const tag = (match[2] ?? "").replace(/\p{P}+$/u, "");
    const start = match.index + (match[1]?.length ?? 0);
    const end = start + 1 + tag.length;
    if (tag && countText(tag, "graphemes") <= MAX_TAG_GRAPHEMES && countText(tag, "utf8_bytes") <= MAX_TAG_BYTES && !overlaps(start, end)) {
      spans.push({ start, end, kind: "tag", value: tag });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** An app.bsky.richtext.facet record. */
export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: Record<string, string>[];
}

/** Facets for the text. A mention whose handle doesn't resolve stays plain text. */
export async function buildFacets(text: string, resolveHandle: (handle: string) => Promise<string | null>): Promise<Facet[]> {
  const facets: Facet[] = [];
  const dids = new Map<string, string | null>();
  let lookupCount = 0;
  for (const span of findSpans(text)) {
    let feature: Record<string, string> | null = null;
    if (span.kind === "link") feature = { $type: "app.bsky.richtext.facet#link", uri: span.value };
    else if (span.kind === "tag") feature = { $type: "app.bsky.richtext.facet#tag", tag: span.value };
    else {
      if (!dids.has(span.value)) dids.set(span.value, lookupCount++ < MAX_MENTION_LOOKUPS ? await resolveHandle(span.value) : null);
      const did = dids.get(span.value);
      if (did) feature = { $type: "app.bsky.richtext.facet#mention", did };
    }
    if (!feature) continue;
    const byteStart = countText(text.slice(0, span.start), "utf8_bytes");
    facets.push({ index: { byteStart, byteEnd: byteStart + countText(text.slice(span.start, span.end), "utf8_bytes") }, features: [feature] });
  }
  return facets;
}
