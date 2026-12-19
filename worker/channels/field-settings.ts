// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Checking a Channel's Field settings against the Connector's own field rules: the same ones a post's
 * fields meet, so a default can never make a post YouTube would refuse.
 */
import { countText } from "../../shared/count-text";
import { FIELD_KEYS, type FieldKey, type FieldSettings, type JsonValue } from "../../shared/domain";
import type { AnyConnector } from "../connector";

/** Fields that never take a default: the title is always asked for, and a release time and a thumbnail are per video. */
const NO_DEFAULT: readonly FieldKey[] = ["title", "publishAt", "thumbnailMediaId"];

/** A refusal, with the dotted path of the offending input. */
export interface FieldSettingsProblem {
  message: string;
  field: string;
}

const isFieldKey = (key: unknown): key is FieldKey => typeof key === "string" && (FIELD_KEYS as readonly string[]).includes(key);

/** Checks one field's value with the Connector's rules; returns the problem in plain words, or null. */
export function checkFieldValue(connector: AnyConnector, key: FieldKey, value: JsonValue): string | null {
  if (key === "description") {
    if (typeof value !== "string") return "The description must be text.";
    const max = connector.content.maxChars;
    return countText(value, connector.content.charCount) > max ? `YouTube descriptions are at most ${max} characters.` : null;
  }
  const schema = connector.options.shape[key];
  if (!schema) return `${connector.name} has no ${key} field.`;
  const parsed = schema.safeParse(value);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "This value isn't allowed.");
}

/**
 * Reads Field settings from a request body. Mandatory fields drop their defaults; a field that isn't
 * mandatory keeps its default only if the Connector accepts it.
 */
export function parseFieldSettings(connector: AnyConnector, input: unknown): { settings: FieldSettings } | { problem: FieldSettingsProblem } {
  const body = (typeof input === "object" && input !== null ? input : {}) as { mandatory?: unknown; defaults?: unknown };
  if (!Array.isArray(body.mandatory) || !body.mandatory.every(isFieldKey)) {
    return { problem: { message: `Mandatory fields are some of: ${FIELD_KEYS.join(", ")}.`, field: "fieldSettings.mandatory" } };
  }
  const mandatory = FIELD_KEYS.filter((key) => (body.mandatory as unknown[]).includes(key));
  if (!mandatory.includes("title")) return { problem: { message: "The title is always mandatory.", field: "fieldSettings.mandatory" } };
  const given = (typeof body.defaults === "object" && body.defaults !== null && !Array.isArray(body.defaults) ? body.defaults : {}) as Record<string, JsonValue>;
  const defaults: FieldSettings["defaults"] = {};
  for (const [key, value] of Object.entries(given)) {
    if (!isFieldKey(key)) return { problem: { message: `${connector.name} has no ${key} field.`, field: `fieldSettings.defaults.${key}` } };
    if (value === null || value === "") continue;
    if (NO_DEFAULT.includes(key)) return { problem: { message: `The ${{ title: "title", publishAt: "release time" }[key as string] ?? "custom thumbnail"} can't have a default.`, field: `fieldSettings.defaults.${key}` } };
    if (mandatory.includes(key)) continue;
    const problem = checkFieldValue(connector, key, value);
    if (problem) return { problem: { message: problem, field: `fieldSettings.defaults.${key}` } };
    defaults[key] = value;
  }
  // A field that isn't mandatory and that YouTube needs a value for takes the Connector's own default.
  for (const key of FIELD_KEYS) {
    if (mandatory.includes(key) || key in defaults) continue;
    const fallback = connector.options.shape[key]?.safeParse(undefined);
    if (fallback?.success && fallback.data !== undefined) defaults[key] = fallback.data as JsonValue;
  }
  return { settings: { mandatory, defaults } };
}
