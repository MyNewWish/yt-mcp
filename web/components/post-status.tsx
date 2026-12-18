// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** How Post statuses look. */
import type { PostStatus } from "../../shared/domain";
import { Pill, type Tone } from "./ui";

const POST_STATUS_LOOKS: Record<PostStatus, { label: string; tone: Tone }> = {
  uploading: { label: "Uploading…", tone: "info" },
  done: { label: "Posted", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
};

/** A Post's status pill. */
export function PostStatusPill({ status }: { status: PostStatus }) {
  const look = POST_STATUS_LOOKS[status];
  return <Pill tone={look.tone}>{look.label}</Pill>;
}

/** Status filters for the Posts list. */
export const POST_FILTERS: { label: string; status: PostStatus | null }[] = [
  { label: "All", status: null },
  { label: "Uploading", status: "uploading" },
  { label: "Posted", status: "done" },
  { label: "Failed", status: "failed" },
];
