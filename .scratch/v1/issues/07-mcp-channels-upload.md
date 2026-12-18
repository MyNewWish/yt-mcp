# 07: MCP: `list_channels` and `create_media_upload`

Spec: `../spec.md` ("MCP tools"); user stories 18, 26–28.

**What to build:** the MCP exposes only the v1 tools (this ticket adds two of them and removes Fanout's others). `list_channels` returns unpaused Channels with id, name and each mandatory field's type and limits. `create_media_upload` keeps Fanout's one-time signed PUT URL, without the 100 MB cap.

**Blocked by:** 06

**Status:** done

- [x] A paused Channel is absent from `list_channels`
- [x] Each Channel lists exactly its mandatory fields with their limits
- [x] An upload over 100 MB (size from 01's findings) is accepted and stored
- [x] A used or expired URL is refused as in Fanout
- [x] `tools/list` shows no tool outside the v1 four (the other two arrive in 08 and 09)

## Notes

- `list_channels` returns `{ id, name, fields }`: `fields` holds each mandatory field's JSON Schema from the YouTube options schema (description: `maxLength` 5000), so limits travel with the Channel.
- The upload cap is now YouTube's 256 GB (`MAX_UPLOAD_BYTES`), for both the dashboard upload and the MCP upload URL. A 150 MB PUT runs in the tests in about 0.3 s.
- The idempotency-key table and its cleanup stay for `post_media` (08).
- `worker/mcp/tools.test.ts` (schema unit tests, outside the two seams) is deleted.
