# 04: No dashboard sign-in; MCP bearer key

Spec: `../spec.md` ("MCP auth"); user stories 5–7, 51.

**What to build:** remove dashboard sign-in, sign-in Providers, the Allowlist, sessions and Fanout's MCP OAuth server and its client approval pages. The MCP endpoint accepts only `Authorization: Bearer <MCP_KEY>`, compared in constant time, and answers 401 otherwise. `MCP_KEY` comes from `.dev.vars` (added to `.dev.vars.example`) and is a blocking Configuration problem when missing. Activity entries name the dashboard or the MCP client (from its `clientInfo`) as the actor, without an email.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Dashboard API works without a session
- [ ] Missing `MCP_KEY` shows the blocking Configuration problem
- [ ] MCP without the key, or with a wrong one, gets 401; with it, `tools/list` works
- [ ] Activity entries show dashboard and MCP actors
- [ ] Glossary and README no longer mention Allowlist or sign-in
