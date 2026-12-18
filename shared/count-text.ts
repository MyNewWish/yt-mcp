// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Counts text the way each network does, so the composer and the server agree. */
import type { CharCount } from "./connector-data";

/** X counts every link as this many characters (t.co). https://docs.x.com/resources/fundamentals/counting-characters */
const X_URL_LENGTH = 23;
/** Code point ranges X counts as one character; everything else (CJK, emoji) counts as two. Same source; values from twitter-text config v3. */
const X_LIGHT_RANGES: readonly [number, number][] = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];

const segmenter = new Intl.Segmenter();

function countGraphemes(text: string): number {
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

/** UTF-8 length, computed from code points so this file needs no runtime APIs. */
function countUtf8Bytes(text: string): number {
  let count = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    count += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
  }
  return count;
}

function countXWeighted(text: string): number {
  let count = 0;
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, () => {
    count += X_URL_LENGTH;
    return "";
  });
  for (const { segment } of segmenter.segment(withoutUrls)) {
    const codePoint = segment.codePointAt(0) ?? 0;
    const isEmoji = /\p{Extended_Pictographic}/u.test(segment);
    count += !isEmoji && X_LIGHT_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high) ? 1 : 2;
  }
  return count;
}

/** The length of `text` as a network counts it. */
export function countText(text: string, method: CharCount): number {
  switch (method) {
    case "graphemes":
      return countGraphemes(text);
    case "utf8_bytes":
      return countUtf8Bytes(text);
    case "x_weighted":
      return countXWeighted(text);
  }
}
