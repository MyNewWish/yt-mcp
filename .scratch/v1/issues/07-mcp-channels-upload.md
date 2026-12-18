# 07: MCP: `list_channels` and `create_media_upload`

Spec: `../spec.md` ("MCP tools"); user stories 18, 26–28.

**What to build:** the MCP exposes only the v1 tools (this ticket adds two of them and removes Fanout's others). `list_channels` returns unpaused Channels with id, name and each mandatory field's type and limits. `create_media_upload` keeps Fanout's one-time signed PUT URL, without the 100 MB cap.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] A paused Channel is absent from `list_channels`
- [ ] Each Channel lists exactly its mandatory fields with their limits
- [ ] An upload over 100 MB (size from 01's findings) is accepted and stored
- [ ] A used or expired URL is refused as in Fanout
- [ ] `tools/list` shows no tool outside the v1 four (the other two arrive in 08 and 09)
