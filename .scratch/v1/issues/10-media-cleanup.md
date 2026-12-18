# 10: Media cleanup

Spec: `../spec.md` ("Media cleanup"); user stories 44–48.

**What to build:** a Post's Media (and thumbnail) is deleted from local R2 when the Post is done; kept when it fails; deleted when the owner deletes it, or the failed Post, from the dashboard. Media never posted is deleted after its upload link expires plus a grace period, run from a Durable Object alarm (no cron). No storage limit anywhere.

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] Done Post: its Media is gone from R2
- [ ] Failed Post: Media is kept and a retry needs no new upload; the dashboard delete removes it
- [ ] Unposted Media is removed after expiry plus grace, and not before
