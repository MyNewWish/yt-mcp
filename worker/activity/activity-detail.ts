// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Activity detail that dashboard routes and MCP tools both record, built one way so their entries read alike. */
import type { PostDetail } from "../../shared/api";
import type { DeliveryId, JsonObject, Schedule } from "../../shared/domain";

/** A Schedule as Activity detail: the mode, and the time when it's scheduled for one. */
export function describeScheduleDetail(schedule: Schedule): JsonObject {
  return schedule.kind === "at" ? { mode: "at", scheduledAt: schedule.at } : { mode: schedule.kind };
}

/** The Deliveries a retry just started: those in the latest manual_retry events, which share one time. */
export function findRetriedDeliveryIds(detail: PostDetail): DeliveryId[] {
  const retries = detail.events.filter((e) => e.type === "manual_retry" && e.deliveryId !== null);
  const lastAt = Math.max(...retries.map((e) => e.createdAt));
  return retries.filter((e) => e.createdAt === lastAt).map((e) => e.deliveryId!);
}
