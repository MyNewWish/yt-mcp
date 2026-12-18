# 08: `post_media` and immediate publishing

Spec: `../spec.md` ("MCP tools", "Publishing"); user stories 19, 29–32, 35, 37–39, 42–43.

**What to build:** `post_media(mediaId, channelId, fields)` accepts exactly the Channel's mandatory fields, fills the rest from its defaults, stores a Post and starts its Durable Object alarm right away; it returns the post id and status `uploading`. Fanout's Post/Delivery collapses into one Post per Channel. Publishing reuses the YouTube Connector's Steps (resumable chunks, processing wait, optional thumbnail) with Fanout's Attempt and retry rules and Budgets per Connector App. The resumable session URL and offset are stored, so a restart resumes.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] An unknown or paused Channel id returns "Channel not found"
- [ ] A missing mandatory field, or a field that isn't mandatory, returns a validation error naming it
- [ ] The same Media posts to two Channels
- [ ] The fake YouTube API sees the chunked resumable upload; a dropped chunk resumes from YouTube's reported offset
- [ ] A Post interrupted mid-upload resumes after the Durable Object restarts
- [ ] A refused thumbnail leaves the Post done
- [ ] Exhausted quota fails the Post with a clear error before starting
