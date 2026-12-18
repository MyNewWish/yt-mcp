// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { ErrorTraits } from "../../shared/domain";
import type { AnyConnector, StepContext, StepInput, StepResult } from "../connector";
import { ConnectorError } from "../connector";

/** An error result; final (not retryable, no reconnect) unless the traits say otherwise. */
export function createErrorResult(message: string, traits: Partial<ErrorTraits> = {}): StepResult {
  return { kind: "error", message, isRetryable: false, needsReconnect: false, retryAfterMs: null, spent: {}, ...traits };
}

/**
 * Runs one publish Step and always returns a StepResult: a thrown ConnectorError keeps its traits, and
 * any other thrown error counts as retryable (the Connector interface's rule).
 */
export async function runStep(connector: AnyConnector, ctx: StepContext, input: StepInput<unknown>): Promise<StepResult> {
  try {
    return await connector.publish(ctx, input as StepInput<never>);
  } catch (error) {
    if (error instanceof ConnectorError) {
      return createErrorResult(error.message, { isRetryable: error.isRetryable, needsReconnect: error.needsReconnect, retryAfterMs: error.retryAfterMs });
    }
    const message = error instanceof Error ? error.message : String(error);
    return createErrorResult(`${connector.name} failed: ${message}`, { isRetryable: true });
  }
}
