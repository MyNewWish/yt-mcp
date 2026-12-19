# 06: Hourly housekeeping

**What to build:** One timer in the Node process runs at start and then every hour. It renews Google logins that are due (one refresh per Connection at a time, since refresh tokens may rotate), records Notifications for Testing-mode logins about to expire, deletes Media files whose Posts are all failed or which no Post uses once they are 7 days old (marking the Media deleted), removes stray `.part` files, prunes Activity older than 90 days, and removes expired sessions. It replaces the Connection and maintenance Durable Objects.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [x] A due login is renewed; two runs at once never refresh the same Connection twice
- [x] A Testing-mode login near expiry produces one Notification, as in v1
- [x] A 7-day-old Media with only failed Posts is deleted; a 6-day-old one and one with a Post uploading are kept
- [x] Activity older than 90 days and expired sessions are removed
- [x] Tests trigger a housekeeping run directly, as v1 tests ran the maintenance alarm
- [x] `npm run check` passes

## Comments

- `worker/maintenance/housekeeping.ts`: `runHousekeeping(env, now)` (the old maintenance run plus expired `oauth_kv` rows and the 7-day Media rule) and `startHousekeeping(env)`, which `server.ts` calls after `prepareDataFolder`: a run at once, then `setInterval` hourly (cleared on SIGTERM); a failed run only logs. Tests call `runUpkeep(env)` in `worker/testing/run-upkeep.ts`, at the test clock's time.
- Connection renewals: `requestRenewal` in `token-refresh.ts` keeps a per-Connection in-flight promise in memory (as `ConnectionObject` did), so concurrent runs share one refresh. The existing "renews once when several runs want it at the same moment" test covers it.
- Removed: `ConnectionObject`, `MaintenanceObject`, `ensureMaintenance` (per request), `FakeDurableObjectNamespace`, the `CONNECTION`/`MAINTENANCE` bindings in `Env`, the binding check and `wrangler.jsonc` (with its DO migration), and `DurableObject` from `worker/node/cloudflare-workers.ts`.
- Decided: stray `.part` files are removed in `prepareDataFolder` (`MediaFolder.removePartFiles`), not by the hourly run, since an hourly run can't tell a stray file from an upload in progress.
- Decided: per the spec, Media never posted now waits 7 days too (was 25 hours); `UNPOSTED_MEDIA_RETENTION_MS` became `MEDIA_RETENTION_MS`. Never-posted Media rows are still deleted outright, as in v1; Media of failed Posts is marked deleted and those Posts get `retry_block = media_deleted`.
- For 07: `runHousekeeping` still calls `ensureMigrated` and logs configuration problems on every run, as the alarm did; with the binding check gone 07 may trim that.
