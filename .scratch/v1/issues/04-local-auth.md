# 04: No dashboard sign-in; MCP bearer key

Spec: `../spec.md` ("MCP auth"); user stories 5–7, 51.

**What to build:** remove dashboard sign-in, sign-in Providers, the Allowlist, sessions and Fanout's MCP OAuth server and its client approval pages. The MCP endpoint accepts only `Authorization: Bearer <MCP_KEY>`, compared in constant time, and answers 401 otherwise. `MCP_KEY` comes from `.dev.vars` (added to `.dev.vars.example`) and is a blocking Configuration problem when missing. Activity entries name the dashboard or the MCP client (from its `clientInfo`) as the actor, without an email.

**Blocked by:** 03

**Status:** done

- [x] Dashboard API works without a session
- [x] Missing `MCP_KEY` shows the blocking Configuration problem
- [x] MCP without the key, or with a wrong one, gets 401; with it, `tools/list` works
- [x] Activity entries show dashboard and MCP actors
- [x] Glossary and README no longer mention Allowlist or sign-in

## Notes

- The Worker answers only requests addressed to localhost, 127.0.0.1, [::1] or host.docker.internal (no sign-in, so this blocks other machines and DNS rebinding). Non-GET dashboard requests still need a same Origin.
- While a blocking Configuration problem remains, every route but GET /api/setup answers 503 `not_configured` (a key mismatch keeps its own `key_mismatch` error), so the setup page is the only thing shown, as sign-in did in Fanout.
- MCP clients are named in Activity by the first product of their User-Agent (`claude-code/2.1.0`): the server keeps no MCP sessions, so the `initialize` client name isn't available on later calls.
- The `email` columns (activity, mcp_idempotency_keys) are written as '' until 05's fresh schema drops them.
