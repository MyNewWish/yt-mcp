// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The dashboard's typed client for the internal API (shared/api.ts). */
import { useCallback, useEffect, useState } from "react";
import type { ApiError, ApiErrorCode, ApiResponse, ApiRoute, ApiRoutes } from "../shared/api";

/** An error answer from the API. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly field: string | null,
  ) {
    super(message);
  }
}

type RouteParts<R extends ApiRoute> = ApiRoutes[R];
/** What a call sends: path params, query and body, as the route declares them. */
export type CallOptions<R extends ApiRoute> = (RouteParts<R> extends { params: infer P } ? { params: P } : { params?: never }) &
  (RouteParts<R> extends { query: infer Q } ? { query?: Q } : { query?: never }) &
  (RouteParts<R> extends { body: infer B } ? { body: B extends "raw_bytes" ? Blob : B } : { body?: never }) & {
    headers?: Record<string, string>;
  };

/** Calls one API route and returns its typed answer; throws ApiRequestError on an error answer. */
export async function callApi<R extends ApiRoute>(route: R, ...[options]: CallOptions<R> extends { params: unknown } | { body: unknown } ? [CallOptions<R>] : [CallOptions<R>?]): Promise<ApiResponse<R>> {
  const [method, template] = route.split(" ") as [string, string];
  const params = (options?.params ?? {}) as Record<string, string>;
  let path = template.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries((options?.query ?? {}) as Record<string, unknown>)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  if (query.size > 0) path += `?${query}`;

  const body = options?.body;
  const isRaw = body instanceof Blob;
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { ...(body !== undefined && !isRaw ? { "content-type": "application/json" } : {}), ...options?.headers },
    body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
  });
  if (response.status === 204) return null as ApiResponse<R>;
  const data = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const error = (data as ApiError | null)?.error;
    throw new ApiRequestError(response.status, error?.code ?? "internal", error?.message ?? "Something went wrong.", error?.field ?? null);
  }
  return data as ApiResponse<R>;
}

/** The state of a load. */
export interface Loaded<T> {
  data: T | null;
  error: ApiRequestError | null;
  isLoading: boolean;
  reload: () => void;
}

/** Loads a GET route when the component mounts and whenever `key` changes. */
export function useApi<R extends ApiRoute>(route: R, options?: CallOptions<R>, key: string = ""): Loaded<ApiResponse<R>> {
  const [state, setState] = useState<{ data: ApiResponse<R> | null; error: ApiRequestError | null; isLoading: boolean }>({
    data: null,
    error: null,
    isLoading: true,
  });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let isCurrent = true;
    setState((s) => ({ ...s, isLoading: true }));
    (callApi as (r: R, o?: CallOptions<R>) => Promise<ApiResponse<R>>)(route, options)
      .then((data) => isCurrent && setState({ data, error: null, isLoading: false }))
      .catch((error: unknown) => {
        if (!isCurrent) return;
        const apiError = error instanceof ApiRequestError ? error : new ApiRequestError(0, "internal", "yt-mcp couldn't be reached.", null);
        setState({ data: null, error: apiError, isLoading: false });
      });
    return () => {
      isCurrent = false;
    };
    // options is a fresh object each render; `key` says when it really changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, key, version]);
  return { ...state, reload };
}

/** A refused form: the message, and which field it was about (null for the whole form). */
export interface FormError {
  message: string;
  field: string | null;
}

/** Explains why a form's request failed. */
export function readFormError(error: unknown): FormError {
  if (error instanceof ApiRequestError) return { message: error.message, field: error.field };
  return { message: "yt-mcp couldn't be reached. Try again.", field: null };
}
