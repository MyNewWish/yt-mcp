# 08: `post_media` and immediate publishing

Spec: `../spec.md` ("MCP tools", "Publishing"); user stories 19, 29–32, 35, 37–39, 42–43.

**What to build:** `post_media(mediaId, channelId, fields)` accepts exactly the Channel's mandatory fields, fills the rest from its defaults, stores a Post and starts its Durable Object alarm right away; it returns the post id and status `uploading`. Fanout's Post/Delivery collapses into one Post per Channel. Publishing reuses the YouTube Connector's Steps (resumable chunks, processing wait, optional thumbnail) with Fanout's Attempt and retry rules and Budgets per Connector App. The resumable session URL and offset are stored, so a restart resumes.

**Blocked by:** 07

**Status:** done

- [ ] An unknown or paused Channel id returns "Channel not found"
- [ ] A missing mandatory field, or a field that isn't mandatory, returns a validation error naming it
- [ ] The same Media posts to two Channels
- [ ] The fake YouTube API sees the chunked resumable upload; a dropped chunk resumes from YouTube's reported offset
- [ ] A Post interrupted mid-upload resumes after the Durable Object restarts
- [ ] A refused thumbnail leaves the Post done
- [ ] Exhausted quota fails the Post with a clear error before starting

## Notes

- Delivery is merged into Post: one Post is one video to one Channel, with its own Durable Object (`POST`) running its Steps. Statuses are pending/running/done/failed internally; the API shows uploading/done/failed.
- The dashboard composer, drafts, scheduling, editing and duplicating are removed; Posts are made only by `post_media`. The dashboard lists Posts, shows one, retries a failed one and deletes one.
- The MCP idempotency key is dropped: a repeated `post_media` makes a second Post.
- Exhausted quota fails the Post before it starts, saying when the quota resets; Try again after that works.
- A Step uploads 32 MB, so an attempt may take up to 10,000 Steps (enough for 256 GB).
- Media is deleted once every Post using it is done, so posting one video to a second Channel must happen before the first Post finishes (or upload it again).
