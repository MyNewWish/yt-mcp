# 02: Stripped copy of Fanout

Spec: `../spec.md` ("Implementation Decisions": Standards, Starting point).

**What to build:** copy Fanout's source without its git history, `.scratch`, `docs/how-*`, `dist`, `.out`, `.wrangler` and `node_modules`, keeping this repo's `CLAUDE.md`, `CODING_STANDARDS.md`, `GLOSSARY.md` and `docs/agents/`. Then delete every Provider but YouTube (code, tests, setup guides, `docs/providers`), the cron trigger and scheduler entry, email Notifications, the media storage limit (`MEDIA_STORAGE_LIMIT_GB`, its check, warning, error and tests), the Deploy-to-Cloudflare button, `npm run setup` and its scripts, the GitHub release workflow and the README's Cloudflare sections. Rename the package to `yt-mcp`. Posting still goes through Fanout's Post/Delivery model for now.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `npm run check` passes
- [ ] `grep -ri` finds no other network's Provider, no `MEDIA_STORAGE_LIMIT`, no `triggers.crons`
- [ ] Every remaining source file carries the license header
- [ ] The YouTube Provider's tests and the Provider contract suite still pass
