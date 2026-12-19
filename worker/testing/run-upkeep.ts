// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Runs housekeeping once, as the server's timer does every hour. */
import { runHousekeeping } from "../maintenance/housekeeping";
import type { FakeEnv } from "./fake-env";

/** Runs one round of housekeeping at the test clock's time. */
export async function runUpkeep(env: FakeEnv): Promise<void> {
  await runHousekeeping(env, Date.now());
}
