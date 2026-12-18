// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** How Post and Delivery statuses look. */
import type { DeliveryStatus, PostStatus } from "../../shared/domain";
import { Pill, type Tone } from "./ui";

const POST_STATUS_LOOKS: Record<PostStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "plain" },
  scheduled: { label: "Scheduled", tone: "info" },
  publishing: { label: "Posting…", tone: "info" },
  published: { label: "Posted", tone: "ok" },
  partial: { label: "Partly posted", tone: "warn" },
  failed: { label: "Failed", tone: "bad" },
};

const DELIVERY_STATUS_LOOKS: Record<DeliveryStatus, { label: string; tone: Tone }> = {
  pending: { label: "Waiting", tone: "plain" },
  running: { label: "Posting…", tone: "info" },
  postponed: { label: "Postponed", tone: "warn" },
  published: { label: "Posted", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
};

/** A Post's status pill; a partly posted one says how many of how many. */
export function PostStatusPill({
  status,
  publishedCount,
  totalCount,
  waitingFor = null,
}: {
  status: PostStatus;
  publishedCount: number;
  totalCount: number;
  /** The Connector whose limit holds a Delivery back, if one does. */
  waitingFor?: string | null;
}) {
  if (waitingFor && (status === "publishing" || status === "scheduled")) return <Pill tone="warn">Waiting: {waitingFor} limit</Pill>;
  const look = POST_STATUS_LOOKS[status];
  return <Pill tone={look.tone}>{status === "partial" ? `${publishedCount} of ${totalCount} posted` : look.label}</Pill>;
}

/** A Delivery's status pill. */
export function DeliveryStatusPill({ status }: { status: DeliveryStatus }) {
  const look = DELIVERY_STATUS_LOOKS[status];
  return <Pill tone={look.tone}>{look.label}</Pill>;
}

/** Status filters for the Posts list, in the design's order. */
export const POST_FILTERS: { label: string; status: PostStatus | null }[] = [
  { label: "All", status: null },
  { label: "Scheduled", status: "scheduled" },
  { label: "Posting", status: "publishing" },
  { label: "Posted", status: "published" },
  { label: "Partly posted", status: "partial" },
  { label: "Failed", status: "failed" },
  { label: "Drafts", status: "draft" },
];
