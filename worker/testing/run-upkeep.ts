// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Fires the maintenance alarm once, as the runtime does every 15 minutes. */
import { MAINTENANCE_OBJECT_NAME, type MaintenanceObject } from "../maintenance/maintenance-object";
import type { FakeEnv } from "./fake-env";

/** Runs one round of upkeep through MaintenanceObject's alarm. */
export async function runUpkeep(env: FakeEnv): Promise<void> {
  await (env.MAINTENANCE.get(env.MAINTENANCE.idFromName(MAINTENANCE_OBJECT_NAME))as unknown as MaintenanceObject).alarm();
}
