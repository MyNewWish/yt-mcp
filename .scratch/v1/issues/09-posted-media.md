# 09: `list_posted_media`, Posts page and retry

Spec: `../spec.md` ("MCP tools"); user stories 20, 33–34, 40–41, 50.

**What to build:** `list_posted_media(channelId?, limit?, cursor?)` returns Posts newest first as `Page<PostSummary>` (Channel, title, status, YouTube video id and link, error), hiding paused Channels' Posts. The dashboard Posts page shows every Post including paused Channels', with retry on a failed Post.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] Paging returns each Post once, newest first; the Channel filter works
- [ ] Posts of a paused Channel are hidden from MCP and shown in the dashboard
- [ ] A failed Post shows its error in both; retry from the dashboard starts a new Attempt
