// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Connector Apps: the user's own developer app for a Connector (client ID and secret), stored encrypted.
 * Secret values are never sent back; saving a form that leaves a secret empty keeps the saved one.
 */
import type { ConnectorId } from "../../shared/domain";
import type { Field, FieldValues } from "../../shared/connector-data";
import { encryptJson } from "../crypto";
import { decryptSaved } from "../config/key-check";
import type { Env } from "../env";
import type { AnyConnector } from "../connector";
import type { SqliteDatabase } from "../storage/sqlite-database";

/** The saved values of a Connector's app, or null when none is saved. */
export async function readConnectorApp(env: Env, connectorId: ConnectorId): Promise<FieldValues | null> {
  const row = await env.DB.prepare("SELECT values_encrypted FROM connector_apps WHERE connector_id = ?").bind(connectorId).first<{ values_encrypted: string }>();
  return row ? decryptSaved<FieldValues>(env, row.values_encrypted) : null;
}

/** The app values a Connector's calls run with: the saved ones, or {} when it needs no app. */
export async function readAppCredentials(env: Env, connector: AnyConnector): Promise<FieldValues> {
  return connector.appFields.length === 0 ? {} : ((await readConnectorApp(env, connector.id)) ?? {});
}

/** Saved values split for the browser: plain values, and which secrets have a value. */
export function toAppView(fields: Field[], values: FieldValues | null): { appValues: FieldValues; savedSecretKeys: string[] } {
  const appValues: FieldValues = {};
  const savedSecretKeys: string[] = [];
  for (const field of fields) {
    const value = values?.[field.key];
    if (!value) continue;
    if (field.isSecret) savedSecretKeys.push(field.key);
    else appValues[field.key] = value;
  }
  return { appValues, savedSecretKeys };
}

/** Typed values over the saved ones: an empty secret keeps the saved secret. */
export function mergeAppValues(fields: Field[], typed: FieldValues, saved: FieldValues | null): FieldValues {
  const merged: FieldValues = {};
  for (const field of fields) {
    const value = (typed[field.key] ?? "").trim();
    if (value) merged[field.key] = value;
    else if (field.isSecret && saved?.[field.key]) merged[field.key] = saved[field.key]!;
  }
  return merged;
}

/** Saves a Connector's app values, encrypted. */
export async function writeConnectorApp(env: Env, connectorId: ConnectorId, values: FieldValues): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO connector_apps (connector_id, values_encrypted, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (connector_id) DO UPDATE SET values_encrypted = excluded.values_encrypted, updated_at = excluded.updated_at`,
  )
    .bind(connectorId, await encryptJson(env.ENCRYPTION_KEY, values), Date.now())
    .run();
}

/** Removes a Connector's saved app. */
export async function deleteConnectorApp(env: Env, connectorId: ConnectorId): Promise<void> {
  await env.DB.prepare("DELETE FROM connector_apps WHERE connector_id = ?").bind(connectorId).run();
}

/** Connectors whose app has been saved. */
export async function listSavedAppConnectorIds(db: SqliteDatabase): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT connector_id FROM connector_apps").all<{ connector_id: string }>();
  return new Set(results.map((r) => r.connector_id));
}
