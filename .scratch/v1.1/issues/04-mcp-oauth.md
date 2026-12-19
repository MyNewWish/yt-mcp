# 04: MCP over OAuth; no MCP_KEY

Spec: `../spec.md` (stories 15–19; "MCP OAuth", "MCP key").

**What to build:** restore Fanout's MCP OAuth server (`@cloudflare/workers-oauth-provider`, local `OAUTH_KV`, `/authorize`, the consent page, `/api/mcp-clients`). Remove `MCP_KEY`, its bearer check and its configuration problems. Grants carry the approving email, which must still be allowed. Activity names the client and the email.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] `/mcp` without a token answers 401 with resource metadata; the discovery documents name the request's origin
- [ ] A client registers, the owner approves it, and its token lists channels and posts
- [ ] A revoked client, and a token of an email no longer allowed, are refused
- [ ] No `MCP_KEY` remains in code, config or docs
