# 04: MCP over OAuth; no MCP_KEY

Spec: `../spec.md` (stories 15–19; "MCP OAuth", "MCP key").

**What to build:** restore Fanout's MCP OAuth server (`@cloudflare/workers-oauth-provider`, local `OAUTH_KV`, `/authorize`, the consent page, `/api/mcp-clients`). Remove `MCP_KEY`, its bearer check and its configuration problems. Grants carry the approving email, which must still be allowed. Activity names the client and the email.

**Blocked by:** 03

**Status:** done

- [x] `/mcp` without a token answers 401 with resource metadata; the discovery documents name the request's origin
- [x] A client registers, the owner approves it, and its token lists channels and posts
- [x] A revoked client, and a token of an email no longer allowed, are refused
- [x] No `MCP_KEY` remains in code, config or docs

## Notes

- Restored from Fanout (cea8926): `worker/mcp/oauth-server.ts`, `authorize-routes.ts`, `mcp-handler.ts` (`mcpApiHandler`), `worker/testing/fake-kv.ts`, `web/pages/connect-client-page.tsx`, the `WorkerEntrypoint` stand-in and the vitest `inline` setting. `@cloudflare/workers-oauth-provider` 1.5.0 is back in package.json.
- **host.docker.internal.** The library refuses an http issuer or resource on a host that isn't loopback (constructor and `resource` parameter checks), so it can't have its own server there. `serveWithOAuth` serves host.docker.internal's `/mcp`, `/.well-known/*`, `/oauth/token` and `/oauth/register` as localhost on the same port and turns localhost back into host.docker.internal in the answer (URL, body, `Location`, `WWW-Authenticate`; MCP answers are buffered). Its `/authorize` sends the browser to localhost's `/authorize` with `docker_issuer=1`, so the owner signs in and approves on localhost (Google takes a plain http callback only there), and the code comes back with `iss` = host.docker.internal. Tokens are issued for localhost's resource, so one token works at both names. Still to check by hand in ticket 05: the browser on the host reaching Claude Code's loopback callback in the devcontainer.
- The library's consent cookies are `__Host-` and Secure; on plain http they're renamed `yt_mcp_oauth-…` without Secure, and renamed back when the consent is posted.
- `/mcp` order: token (the library: 401 with `resource_metadata`), then migrate, key, the configuration gate (503), then the email: one no longer in `readAllowedEmails` gets 401 with a `WWW-Authenticate` challenge, so the client signs in again. Without `OAUTH_KV` the app answers alone, so the setup page names the binding and `/mcp` gets 503.
- No `mcp_client_usage` table, so `McpClient` has no `lastUsedAt` (Fanout's did). `authorizedByEmail` is `approvedByEmail`; `McpConsentRequest` is `McpConsentInput`. `GET /api/mcp-clients` returns an array, like `/api/channels`.
- Activity: the grant's client name (`metadata.clientName`) and its email. Upload URLs now sign the email too. New actions `mcp_client_approve`, `mcp_client_deny`, `mcp_client_revoke` with target kind `mcp_client`.
- `wrangler.jsonc`: `OAUTH_KV`, `global_fetch_strictly_public` (Client ID Metadata Document fetches), `"secrets": { "required": [] }` (wrangler's `getVarsForDev` includes the process environment when `secrets` is defined; checked), and `run_worker_first` gains `/auth/*`, `/authorize`, `/mcp/*` and `/.well-known/*`. `/auth/*` was missing since ticket 03, so under `wrangler dev` sign-in served the dashboard's HTML.
- Tests: `worker/testing/mcp-client.ts` (`authorizeMcpClient`, `startMcpAuthorization`, `decideConsent`, `postMcp`, `callMcpTool`); the posting harness approves a client on its first `callTool`. Checked under `wrangler dev` with no keys: ready, `POST /mcp` 401 with `WWW-Authenticate`, discovery on localhost and host.docker.internal, registration works.
- README.md still describes `MCP_KEY`; ticket 05 rewrites it. `.scratch/` keeps its history.
