# 04: Uploading a Post: one videos.insert, a queue of 2, no resume

**What to build:** `post_media` and the dashboard's Post a video create Posts that upload through an in-process queue: at most 2 uploads at once, oldest first, each one `@googleapis/youtube` `videos.insert` streaming the file from the data folder, with snippet and status built from the Post's fields exactly as in v1. The answer comes back at once with status `uploading`. On success the Post gets its YouTube id and link. On failure it fails with the reason (quota, upload limit, needs reconnect, refused metadata, network), with no automatic retry. Try again re-checks the Post and queues it again, uploading from the start and counting one upload against the Budget. On start, a Post left uploading or waiting by a restart is marked failed: "Interrupted by a restart. Press Try again." A Media file is deleted once every Post using it has succeeded; a failed Post keeps it. The Connector's step-based `publish` becomes one call returning the id and link; the echo Connector and the contract suite follow. The Post Durable Object, Steps and saved upload state go.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [ ] An MCP `post_media` and a dashboard post each upload to the fake YouTube with the right title, description, tags, category, privacy and made-for-kids
- [ ] Three Posts queued at once: two upload, the third waits and then uploads
- [ ] A failed upload fails the Post with its reason and doesn't retry; Try again uploads the whole file again
- [ ] A Post uploading at a restart is failed on the next start with the restart message
- [ ] A Media used by two Posts is deleted only after both succeed; one failure keeps it
- [ ] Quota exhaustion still refuses a Post before it starts
- [ ] The Connector contract suite passes on the single-call publish
- [ ] Tests for resumable sessions, byte offsets and Step scheduling are removed
- [ ] `npm run check` passes
