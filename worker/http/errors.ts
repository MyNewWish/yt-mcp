// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { API_ERROR_STATUS, type ApiError, type ApiErrorCode } from "../../shared/api";
import type { ConnectorError } from "../connector";

/** An ApiError response with the status its code is sent with. */
export function createErrorResponse(code: ApiErrorCode, message: string, field?: string): Response {
  const body: ApiError = { error: { code, message, field: field ?? null } };
  return Response.json(body, { status: API_ERROR_STATUS[code] });
}

/** The API error for a Connector's refusal: a dead login, a temporary limit, or bad input. */
export function createConnectorErrorResponse(error: ConnectorError): Response {
  const code = error.needsReconnect ? "needs_reconnect" : error.isRetryable ? "rate_limited" : "validation";
  return createErrorResponse(code, error.message);
}
