# 03: Rename Provider to Connector

Spec: `../spec.md` ("Glossary changes", "Starting point"); `GLOSSARY.md`; `CODING_STANDARDS.md` section 1.

**What to build:** a mechanical rename across types, ids, files, folders, API paths, MCP text and UI text: Provider → Connector, Provider App → Connector App, `ProviderId` → `ConnectorId`, `ProviderError` → `ConnectorError`, `ProviderContext` → `ConnectorContext`, the Provider contract suite → the Connector contract suite. Stored data keeps working: existing migrations are not edited (the fresh schema comes in 05).

**Blocked by:** 02

**Status:** done

- [x] `npm run check` passes
- [x] `grep -rni provider` outside `migrations/` and outside outside-protocol names (OAuth `provider` fields) finds nothing
- [x] Dashboard pages and the MCP tool descriptions say Connector

## Notes

- Kept on purpose: SQL names (`provider_id`, `provider_apps`, `text_by_provider`, `options_by_provider`) until 05's fresh schema; the sign-in code (`worker/auth/`, sign-in Providers), deleted in 04; `workers-oauth-provider` and React's `Context.Provider`.
- Also renamed the brand Fanout to yt-mcp in code and UI text (key-derivation and key-check strings included: nothing is released). The footer's source link still points at Fanout's repo until this repo has a home.
