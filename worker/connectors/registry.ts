// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The only place that lists Connectors. */
import type { ConnectorId } from "../../shared/domain";
import type { AnyConnector } from "../connector";
import { youtubeConnector } from "./youtube/youtube";

/** Every Connector, in the order the dashboard shows them. */
export const CONNECTORS: readonly AnyConnector[] = [youtubeConnector as unknown as AnyConnector];

/** The Connector with this id, or null. */
export function findConnector(id: ConnectorId): AnyConnector | null {
  return CONNECTORS.find((connector) => connector.id === id) ?? null;
}
