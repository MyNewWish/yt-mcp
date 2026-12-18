// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * One object per Delivery; its alarm is the schedule, and each alarm runs one Step. The alarm handler
 * never throws: the runtime retries a thrown alarm only a few times, then drops it.
 */
import { DurableObject } from "cloudflare:workers";
import type { DeliveryId } from "../../shared/domain";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { RETRY_POLICY } from "../scheduler";
import type { GuardedCall } from "./run-once";
import { abandonDelivery, runDeliveryStep, type NextStep, type StepJournal, type StepOutcome } from "./run-delivery";

/** Storage keys. */
const DELIVERY_ID_KEY = "deliveryId";
const STEP_NUMBER_KEY = "stepNumber";
const OUTCOME_KEY = "outcome";
const INFRA_FAILURE_COUNT_KEY = "infraFailureCount";
/** Followed by the Connector's key: one guarded call. Kept until the Delivery is armed again (Retry). */
const GUARDED_CALL_PREFIX = "call:";

/** The wait after the nth consecutive failure of our own storage: doubling, capped. */
export function computeInfraRetryMs(failureCount: number): number {
  const { baseMs, maxMs } = RETRY_POLICY.infraRetry;
  return Math.min(baseMs * 2 ** (failureCount - 1), maxMs);
}

/** The Durable Object behind one Delivery. */
export class DeliveryObject extends DurableObject<Env> {
  /** Starts (or restarts) the Delivery: forgets earlier progress and sets the alarm. */
  async arm(deliveryId: DeliveryId, runAt: number): Promise<void> {
    const storage = this.ctx.storage;
    await storage.deleteAll();
    await storage.put(DELIVERY_ID_KEY, deliveryId);
    await storage.put(STEP_NUMBER_KEY, 0);
    await storage.setAlarm(Math.max(runAt, Date.now()));
  }

  /**
   * Re-arms a Delivery whose alarm went missing. A no-op when an alarm is set. Keeps the step count and
   * any journaled outcome: the claim in D1 and the journal still guarantee it publishes at most once.
   */
  async ensureArmed(deliveryId: DeliveryId): Promise<boolean> {
    const storage = this.ctx.storage;
    if ((await storage.getAlarm()) !== null) return false;
    const storedId = await storage.get<DeliveryId>(DELIVERY_ID_KEY);
    if (storedId && storedId !== deliveryId) return false;
    if (!storedId) {
      await storage.put(DELIVERY_ID_KEY, deliveryId);
      await storage.put(STEP_NUMBER_KEY, 0);
    }
    await storage.setAlarm(Date.now());
    return true;
  }

  /** Stops the Delivery. */
  async cancel(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm(): Promise<void> {
    const storage = this.ctx.storage;
    const deliveryId = await storage.get<DeliveryId>(DELIVERY_ID_KEY);
    if (!deliveryId) return;
    const stepNumber = ((await storage.get<number>(STEP_NUMBER_KEY)) ?? 0) + 1;
    await storage.put(STEP_NUMBER_KEY, stepNumber);
    let next: NextStep | null;
    try {
      await ensureMigrated(this.env.DB);
      next = await runDeliveryStep(this.env, deliveryId, stepNumber, this.createJournal());
      await storage.delete(INFRA_FAILURE_COUNT_KEY);
    } catch (error) {
      const afterMs = await this.handleInfraFailure(deliveryId, error);
      next = afterMs === null ? null : { afterMs, isNewAttempt: false };
    }
    // Cancelled while the Step ran: don't re-arm.
    if (next === null || (await storage.get<DeliveryId>(DELIVERY_ID_KEY)) !== deliveryId) return;
    // A retry starts again from Step 1.
    if (next.isNewAttempt) await storage.put(STEP_NUMBER_KEY, 0);
    await storage.setAlarm(Date.now() + next.afterMs);
  }

  private async handleInfraFailure(deliveryId: DeliveryId, error: unknown): Promise<number | null> {
    const storage = this.ctx.storage;
    const failureCount = ((await storage.get<number>(INFRA_FAILURE_COUNT_KEY)) ?? 0) + 1;
    await storage.put(INFRA_FAILURE_COUNT_KEY, failureCount);
    console.error(`Delivery ${deliveryId}: step failed (${failureCount}/${RETRY_POLICY.infraRetry.maxFailureCount}):`, error);
    if (failureCount < RETRY_POLICY.infraRetry.maxFailureCount) return computeInfraRetryMs(failureCount);
    // The network already answered: keep trying to record that, never mark it failed.
    if (await storage.get(OUTCOME_KEY)) return RETRY_POLICY.infraRetry.maxMs;
    try {
      await abandonDelivery(this.env, deliveryId, "yt-mcp couldn't reach its database to publish this. Use Retry.");
      return null;
    } catch {
      return RETRY_POLICY.infraRetry.maxMs;
    }
  }

  private createJournal(): StepJournal {
    const storage = this.ctx.storage;
    return {
      load: () => storage.get<StepOutcome>(OUTCOME_KEY),
      save: (outcome) => storage.put(OUTCOME_KEY, outcome),
      clear: async () => void (await storage.delete(OUTCOME_KEY)),
      calls: {
        load: (key) => storage.get<GuardedCall>(`${GUARDED_CALL_PREFIX}${key}`),
        save: (key, call) => storage.put(`${GUARDED_CALL_PREFIX}${key}`, call),
        clear: async (key) => void (await storage.delete(`${GUARDED_CALL_PREFIX}${key}`)),
      },
    };
  }
}
