# 03: Rename Provider to Connector

Spec: `../spec.md` ("Glossary changes", "Starting point"); `GLOSSARY.md`; `CODING_STANDARDS.md` section 1.

**What to build:** a mechanical rename across types, ids, files, folders, API paths, MCP text and UI text: Provider → Connector, Provider App → Connector App, `ProviderId` → `ConnectorId`, `ProviderError` → `ConnectorError`, `ProviderContext` → `ConnectorContext`, the Provider contract suite → the Connector contract suite. Stored data keeps working: existing migrations are not edited (the fresh schema comes in 05).

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] `npm run check` passes
- [ ] `grep -rni provider` outside `migrations/` and outside outside-protocol names (OAuth `provider` fields) finds nothing
- [ ] Dashboard pages and the MCP tool descriptions say Connector
