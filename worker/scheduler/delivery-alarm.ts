// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Setting and stopping a Delivery's alarm from outside its Durable Object. */
import type { DeliveryId } from "../../shared/domain";
import type { Env } from "../env";
import type { DeliveryObject } from "./delivery-object";

function getDeliveryObject(env: Env, deliveryId: DeliveryId): DurableObjectStub<DeliveryObject> {
  return env.DELIVERY.get(env.DELIVERY.idFromName(deliveryId));
}

/** Sets a Delivery to run at `runAt`. */
export async function armDelivery(env: Env, deliveryId: DeliveryId, runAt: number): Promise<void> {
  await getDeliveryObject(env, deliveryId).arm(deliveryId, runAt);
}

/** Stops a Delivery's alarm. */
export async function cancelDelivery(env: Env, deliveryId: DeliveryId): Promise<void> {
  await getDeliveryObject(env, deliveryId).cancel();
}

/** Sets an alarm for now if the Delivery has none; true when it had to. Never resets progress. */
export async function ensureDeliveryArmed(env: Env, deliveryId: DeliveryId): Promise<boolean> {
  return getDeliveryObject(env, deliveryId).ensureArmed(deliveryId);
}
