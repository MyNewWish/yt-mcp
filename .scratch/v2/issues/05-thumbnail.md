# 05: Thumbnail after processing

**What to build:** A Post with a custom thumbnail, once its video is up, checks YouTube's processing every 30 seconds for up to 30 minutes (1 quota unit a check), then sets the thumbnail with `@googleapis/youtube` `thumbnails.set`. The wait doesn't hold one of the queue's 2 upload places. If YouTube refuses the thumbnail, the wait times out, or a restart interrupts it, the Post is still done with its video link, and a note says the thumbnail wasn't set. The thumbnail Media is deleted with the video's, by the same rules.

**Blocked by:** 04

**Status:** ready-for-agent

- [x] A Post with a thumbnail sets it after the fake YouTube reports processing succeeded
- [x] While one Post waits for processing, two other uploads run
- [x] A refused thumbnail and a 30-minute timeout each leave the Post done with a note
- [x] A restart during the wait leaves the Post done with a note on the next start
- [x] `npm run check` passes

## Comments

- Connector interface: `Published` gained an optional `finish(): Promise<Finished>` (`{ spent, note }`), never throwing. YouTube's `publish` returns after `videos.insert` with a `finish` that waits 30 s, checks `videos.list(processingDetails)` (1 unit) up to 60 times, then `thumbnails.set` (50 units), all through `openYouTube`/`callLibrary`. Refusal, failed processing and the 30-minute timeout come back as a note; the old hand-written `setThumbnail` is gone.
- `runUpload`: when `finish` is present, the Post stays `running` and gets its `video_id`, `url`, `published_at` and the upload's spending (`recordVideoLink`); then `env.UPLOADS.follow(...)` runs `finish` outside the 2 places and records `done`, the note appended to the `done` event's message ("Uploaded to YouTube · x. The thumbnail wasn't set: …"), and deletes the Media as usual. `UploadQueue.run()` in tests waits for follow-ups too, so a test with a thumbnail must fake `setTimeout` and advance time (see `youtube-upload.test.ts`, and the one test changed in `media-cleanup.test.ts`).
- No migration: "waiting for the thumbnail" is `status = 'running' AND video_id IS NOT NULL`. While waiting the dashboard shows the Post as uploading (as v1 did). `failInterruptedPosts` makes those `done` with a restart note and deletes their files before failing the rest; `stopChannelPosts` now skips them.
- Open: the wait uses the access token from the upload; a login that expires during a long upload plus wait gives a "thumbnail wasn't set" note rather than a renewal. `estimateCost` still reserves 50 + 10 units.
- For 07: `YOUTUBE_API` (www.googleapis.com) is gone from the fake; every YouTube route is on the library's hosts.
