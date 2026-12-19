# 04: Uploading a Post: one videos.insert, a queue of 2, no resume

**What to build:** `post_media` and the dashboard's Post a video create Posts that upload through an in-process queue: at most 2 uploads at once, oldest first, each one `@googleapis/youtube` `videos.insert` streaming the file from the data folder, with snippet and status built from the Post's fields exactly as in v1. The answer comes back at once with status `uploading`. On success the Post gets its YouTube id and link. On failure it fails with the reason (quota, upload limit, needs reconnect, refused metadata, network), with no automatic retry. Try again re-checks the Post and queues it again, uploading from the start and counting one upload against the Budget. On start, a Post left uploading or waiting by a restart is marked failed: "Interrupted by a restart. Press Try again." A Media file is deleted once every Post using it has succeeded; a failed Post keeps it. The Connector's step-based `publish` becomes one call returning the id and link; the echo Connector and the contract suite follow. The Post Durable Object, Steps and saved upload state go.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [x] An MCP `post_media` and a dashboard post each upload to the fake YouTube with the right title, description, tags, category, privacy and made-for-kids
- [x] Three Posts queued at once: two upload, the third waits and then uploads
- [x] A failed upload fails the Post with its reason and doesn't retry; Try again uploads the whole file again
- [x] A Post uploading at a restart is failed on the next start with the restart message
- [x] A Media used by two Posts is deleted only after both succeed; one failure keeps it
- [x] Quota exhaustion still refuses a Post before it starts
- [x] The Connector contract suite passes on the single-call publish
- [x] Tests for resumable sessions, byte offsets and Step scheduling are removed
- [x] `npm run check` passes

## Comments

- The queue is `worker/scheduler/upload-queue.ts` (`UploadQueue`, 2 at once, FIFO), reached as `env.UPLOADS` (it replaced the `POST` binding in `Env`, `wrangler.jsonc` and the binding check). The server makes it with `new UploadQueue((id) => runUpload(env, id))`; tests get one that starts nothing until `await env.UPLOADS.run()`, which drains the line (this replaced every `env.POST.runAlarms`).
- `worker/scheduler/run-post.ts` `runUpload`: Budget check (a refusal fails the Post before it starts, as v1), claim (`pending` → `running`), one `connector.publish`, record. A `ConnectorError` keeps its traits; any other throw is a network failure. Recording the outcome is retried in memory (0 s, 1 s, 10 s, 60 s) since YouTube already has the video; a database failure *before* the upload fails the Post ("couldn't read its database"). A refused login with another working Connection to the Channel still re-queues at once (nothing was uploaded), as v1 did.
- Restart: `prepareDataFolder` calls `failInterruptedPosts`, which fails every `pending`/`running` Post with "Interrupted by a restart. Press Try again.", releases its reserved post and raises a `post_failed` Notification. The test restarts with `createFakeEnv(dataDir)` on the same folder.
- Budget: the upload counts only when `videos.insert` succeeded (`spent: { upload: 1 }`); a refused or dropped upload gives its reservation back, as the existing "gives back the allowance" test expects.
- Connector interface: `publish(ctx: ConnectorContext, input: PublishInput) => Promise<Published>` (`{ platformPostId, url, spent }`). `StepContext`, `StepInput`, `StepResult`, `RunOnce` (and `run-once.ts`, `run-step.ts`, `post-object.ts`, `post-alarm.ts`, `RETRY_POLICY`) are gone; `MediaHandle.open()` no longer takes a range. The contract suite publishes once and checks: created exactly once, a 503 mid-upload fails retryable with one request, refused = final, 429 keeps Retry-After, 401 = reconnect.
- YouTube: `videos.insert` through `openYouTube`/`callLibrary`, body `Readable.fromWeb(video.open())`, i.e. multipart, streamed. The fake's route is `YOUTUBE_INSERT` (`POST https://youtube.googleapis.com/upload/youtube/v3/videos`); it parses the multipart body and records `{ id, metadata, sizeBytes }`. `countUploadStarts` is now `countUploads`.
- **For 05:** `setThumbnail` in `youtube.ts` is a `shortcut:` — it sets the thumbnail right after the upload with the old hand-written fetch to `www.googleapis.com/upload/.../thumbnails/set`, with no processing wait and no note on the Post (any failure only logs; the video is never failed for it). The processing-check route `GET www.googleapis.com/youtube/v3/videos` and `processingCheckCount` are still in the fake, unused. 05 needs: the wait outside the queue's 2 places (e.g. a second job after `runUpload` records done, not inside `publish`, or `publish` returning before the thumbnail), the library's `thumbnails.set`, a note field/event on the Post, and restart handling for a waiting thumbnail (Post already `done`, so `failInterruptedPosts` won't touch it).
- **For 06:** the Connection and maintenance Durable Objects are untouched and still `FakeDurableObjectNamespace` in `server.ts` (the `shortcut:` there now names only them). `rearmLostPosts` was removed from maintenance (nothing to re-arm). `sweepMedia` still uses the 25-hour unposted rule; the 7-day rule for Media whose Posts all failed is 06's. Stray `.part` files are 06's too.
- Left as is: the `posts` columns `state`, `run_at`, `auto_retry_count` (no migration; `state`/`run_at` still get their insert defaults) and `PostDetail.autoRetryCount` with the dashboard's "Failed after N automatic tries" text, now always 0. A later ticket may drop them.
- Fixed on the way: `writeTestDashboard` wrote one shared `dist` folder that parallel test files rewrote while others read it (a flaky `node-app.test.ts`); each call now gets its own folder.
- GLOSSARY: Step removed; Attempt and Media reworded as the spec says.
