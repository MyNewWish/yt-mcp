# 05: Thumbnail after processing

**What to build:** A Post with a custom thumbnail, once its video is up, checks YouTube's processing every 30 seconds for up to 30 minutes (1 quota unit a check), then sets the thumbnail with `@googleapis/youtube` `thumbnails.set`. The wait doesn't hold one of the queue's 2 upload places. If YouTube refuses the thumbnail, the wait times out, or a restart interrupts it, the Post is still done with its video link, and a note says the thumbnail wasn't set. The thumbnail Media is deleted with the video's, by the same rules.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] A Post with a thumbnail sets it after the fake YouTube reports processing succeeded
- [ ] While one Post waits for processing, two other uploads run
- [ ] A refused thumbnail and a 30-minute timeout each leave the Post done with a note
- [ ] A restart during the wait leaves the Post done with a note on the next start
- [ ] `npm run check` passes
