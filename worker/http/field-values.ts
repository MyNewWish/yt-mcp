// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { Field, FieldValues } from "../../shared/connector-data";

/** A problem with one typed value. */
export interface FieldProblem {
  field: string;
  message: string;
}

/** Checks typed values against their Fields: required ones present, patterns matched. */
export function validateFieldValues(fields: Field[], values: FieldValues, pathPrefix: string): FieldProblem | null {
  for (const field of fields) {
    const value = (values[field.key] ?? "").trim();
    if (!value) {
      if (field.isOptional) continue;
      return { field: `${pathPrefix}.${field.key}`, message: `${field.label} is required.` };
    }
    if (field.pattern && !new RegExp(field.pattern).test(value)) {
      return { field: `${pathPrefix}.${field.key}`, message: `${field.label} doesn't look right${field.placeholder ? `, e.g. ${field.placeholder}` : ""}.` };
    }
  }
  return null;
}

/** Reads a JSON body as an object; null when it isn't one. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}
