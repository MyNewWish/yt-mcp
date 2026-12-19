# 06: Hourly housekeeping

**What to build:** One timer in the Node process runs at start and then every hour. It renews Google logins that are due (one refresh per Connection at a time, since refresh tokens may rotate), records Notifications for Testing-mode logins about to expire, deletes Media files whose Posts are all failed or which no Post uses once they are 7 days old (marking the Media deleted), removes stray `.part` files, prunes Activity older than 90 days, and removes expired sessions. It replaces the Connection and maintenance Durable Objects.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] A due login is renewed; two runs at once never refresh the same Connection twice
- [ ] A Testing-mode login near expiry produces one Notification, as in v1
- [ ] A 7-day-old Media with only failed Posts is deleted; a 6-day-old one and one with a Post uploading are kept
- [ ] Activity older than 90 days and expired sessions are removed
- [ ] Tests trigger a housekeeping run directly, as v1 tests ran the maintenance alarm
- [ ] `npm run check` passes
