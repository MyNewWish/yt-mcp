// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Checks a Post's media against one Connector's limits; the composer and the server share it. */
import type { Media } from "./domain";
import type { ContentLimits, MediaRule } from "./connector-data";


function describeMegabytes(bytes: number): string {
  return `${Math.round(bytes / 100_000) / 10} MB`;
}

function describeMinutes(ms: number): string {
  const minutes = ms / 60_000;
  return minutes >= 1 && Number.isInteger(minutes) ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.round(ms / 1000)} seconds`;
}

function checkKind(connectorName: string, rule: MediaRule, files: Pick<Media, "type" | "kind" | "sizeBytes" | "durationMs">[], noun: "image" | "video"): string[] {
  if (files.length === 0) return [];
  if (rule.maxCount === 0) return [`${connectorName} doesn't take ${noun}s.`];
  const problems: string[] = [];
  if (files.length > rule.maxCount) {
    problems.push(rule.maxCount === 1 ? `${connectorName} takes one ${noun} per post.` : `${connectorName} allows at most ${rule.maxCount} ${noun}s per post.`);
  }
  for (const file of files) {
    if (!rule.types.includes(file.type)) problems.push(`${connectorName} doesn't accept ${file.type.split("/")[1]?.toUpperCase()} ${noun}s.`);
    if (rule.maxBytes && file.sizeBytes > rule.maxBytes) problems.push(`${connectorName} accepts ${noun}s up to ${describeMegabytes(rule.maxBytes)}.`);
    if (rule.maxDurationMs && file.durationMs && file.durationMs > rule.maxDurationMs) {
      problems.push(`${connectorName} takes ${noun}s up to ${describeMinutes(rule.maxDurationMs)} long.`);
    }
  }
  return problems;
}

/** Problems with this media for this Connector, in plain words; empty when it fits. */
export function findMediaProblems(connectorName: string, limits: ContentLimits, media: Pick<Media, "type" | "kind" | "sizeBytes" | "durationMs">[]): string[] {
  const images = media.filter((m) => m.kind === "image");
  const videos = media.filter((m) => m.kind === "video");
  const problems: string[] = [];
  if (limits.needsMedia && media.length === 0) {
    const kinds = [limits.images.maxCount > 0 ? "an image" : null, limits.videos.maxCount > 0 ? "a video" : null].filter(Boolean);
    problems.push(`${connectorName} needs ${kinds.join(" or ") || "media"}.`);
  }
  if (!limits.allowsMixedMedia && images.length > 0 && videos.length > 0) problems.push(`${connectorName} can't mix images and a video in one post.`);
  problems.push(...checkKind(connectorName, limits.images, images, "image"), ...checkKind(connectorName, limits.videos, videos, "video"));
  return [...new Set(problems)];
}
