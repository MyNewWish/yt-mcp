# 02: Stripped copy of Fanout

Spec: `../spec.md` ("Implementation Decisions": Standards, Starting point).

**What to build:** copy Fanout's source without its git history, `.scratch`, `docs/how-*`, `dist`, `.out`, `.wrangler` and `node_modules`, keeping this repo's `CLAUDE.md`, `CODING_STANDARDS.md`, `GLOSSARY.md` and `docs/agents/`. Then delete every Provider but YouTube (code, tests, setup guides, `docs/providers`), the cron trigger and scheduler entry, email Notifications, the media storage limit (`MEDIA_STORAGE_LIMIT_GB`, its check, warning, error and tests), the Deploy-to-Cloudflare button, `npm run setup` and its scripts, the GitHub release workflow and the README's Cloudflare sections. Rename the package to `yt-mcp`. Posting still goes through Fanout's Post/Delivery model for now.

**Blocked by:** 01

**Status:** done

- [x] `npm run check` passes
- [x] `grep -ri` finds no other network's Provider, no `MEDIA_STORAGE_LIMIT`, no `triggers.crons`
- [x] Every remaining source file carries the license header
- [x] The YouTube Provider's tests and the Provider contract suite still pass

## Notes

- Cron replaced by `MaintenanceObject`: one Durable Object whose alarm runs the old cron's upkeep every 15 minutes; every request makes sure it is scheduled (`wrangler dev` fires alarms but never crons).
- Tests that used the fake Bluesky or X now post videos to the fake YouTube through a YouTube posting harness. Deleted, with no YouTube equivalent: the UTC-midnight daily limit test, Bluesky's app-password connect route in the Activity routes table, and the 3-minute video length check.
- Found, not fixed (pre-existing in Fanout): `/api/budgets/check` always weighs `{ post: 1 }`, so it never warns about YouTube's upload limit. Fix in 08.
- Remaining mentions of other networks are comments explaining generic Provider features (credentials connect, pulled media); those features go when 08 collapses posting to YouTube only.
