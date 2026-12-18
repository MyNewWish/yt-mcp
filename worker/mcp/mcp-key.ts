// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The MCP endpoint's one credential: MCP_KEY, sent as `Authorization: Bearer <MCP_KEY>`. */
import { hashSha256 } from "../crypto";
import type { Env } from "../env";

/**
 * Whether the request carries MCP_KEY. Both sides are hashed first, so the comparison takes the same
 * time whatever the bytes and lengths are.
 */
export async function hasMcpKey(env: Env, request: Request): Promise<boolean> {
  const sent = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!sent || !env.MCP_KEY) return false;
  const [a, b] = await Promise.all([hashSha256(sent), hashSha256(env.MCP_KEY)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
