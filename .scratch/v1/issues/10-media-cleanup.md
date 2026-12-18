# 10: Media cleanup

Spec: `../spec.md` ("Media cleanup"); user stories 44–48.

**What to build:** a Post's Media (and thumbnail) is deleted from local R2 when the Post is done; kept when it fails; deleted when the owner deletes it, or the failed Post, from the dashboard. Media never posted is deleted after its upload link expires plus a grace period, run from a Durable Object alarm (no cron). No storage limit anywhere.

**Blocked by:** 09

**Status:** done

- [x] Done Post: its Media is gone from R2
- [x] Failed Post: Media is kept and a retry needs no new upload; the dashboard delete removes it
- [x] Unposted Media is removed after expiry plus grace, and not before

## Notes

- A video several Posts use is deleted only once every one of them is done; a failed Post's own delete (`DELETE /api/posts/:id/media`, "Delete the video from yt-mcp" on its page) keeps it while another Post still uploads it.
- Deleting a failed Post's video keeps the Post with retry blocked (`media_deleted`); deleting the Post removes its files unless another Post points at them.
- Unposted media is swept 25 hours after upload (the upload link's hour plus a day) by the maintenance alarm. The 30-day expiry for failed Posts' media is gone: it stays until the owner deletes it.
