// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker's bindings and configuration. Secrets come from `.dev.vars` (or the container's
 * environment): never from the repo or the database, and never changeable from inside the app.
 */
import type { ConnectionObject } from "./scheduler/connection-object";
import type { DeliveryObject } from "./scheduler/delivery-object";
import type { MaintenanceObject } from "./maintenance/maintenance-object";

export interface Env {
  DB: D1Database;
  /** Uploaded media and thumbnails. */
  MEDIA: R2Bucket;
  /** One object per Delivery; its alarm is the schedule. */
  DELIVERY: DurableObjectNamespace<DeliveryObject>;
  /** One object per Channel; serialises token refreshes (rotating refresh tokens work only once). */
  CONNECTION: DurableObjectNamespace<ConnectionObject>;
  /** One object; its alarm runs upkeep every 15 minutes. */
  MAINTENANCE: DurableObjectNamespace<MaintenanceObject>;
  ASSETS: Fetcher;

  /** Encrypts tokens and Connector App secrets; signs media and upload URLs. Never replaced by setup. */
  ENCRYPTION_KEY: string;
  /** The MCP endpoint's bearer key; at least 32 characters. */
  MCP_KEY: string;
}
