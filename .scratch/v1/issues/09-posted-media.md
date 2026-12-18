# 09: `list_posted_media`, Posts page and retry

Spec: `../spec.md` ("MCP tools"); user stories 20, 33–34, 40–41, 50.

**What to build:** `list_posted_media(channelId?, limit?, cursor?)` returns Posts newest first as `Page<PostSummary>` (Channel, title, status, YouTube video id and link, error), hiding paused Channels' Posts. The dashboard Posts page shows every Post including paused Channels', with retry on a failed Post.

**Blocked by:** 08

**Status:** done

- [x] Paging returns each Post once, newest first; the Channel filter works
- [x] Posts of a paused Channel are hidden from MCP and shown in the dashboard
- [x] A failed Post shows its error in both; retry from the dashboard starts a new Attempt

## Notes

- `list_posted_media` returns `Page<PostSummary>`; paused Channels' Posts are left out, so asking for a paused Channel gives an empty page (the same as an unknown one).
- The dashboard Posts page, detail page and retry came with ticket 08.
