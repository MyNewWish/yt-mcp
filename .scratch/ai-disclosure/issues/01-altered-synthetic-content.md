# 01: Uploads declare altered or synthetic (AI) content, "yes" by default

**What to build:** YouTube asks whether a video contains altered or synthetic content (AI). Add it as a new YouTube post field, "Altered or synthetic content", and send it to YouTube as the video's AI-content declaration (`status.containsSyntheticMedia`) on every upload. The field shows up wherever the other post fields do: a Channel's Field settings (mandatory or a default), the Post a video page, post details, and the MCP's options when it is mandatory. When nothing sets it, the value is "yes". That includes Channels connected before this change, whose saved Field settings have no value for it.

**Blocked by:** None (can start immediately).

**Status:** done

- [x] An upload with no value for the field sends "yes" to YouTube, both for a new Channel and for a Channel whose saved Field settings predate the field.
- [x] A Channel default of "no" sends "no". A post value overrides the Channel default as other fields do.
- [x] A new Channel's Field settings default the field to "yes".
- [x] A Field settings default for the field that isn't true or false is rejected with a problem naming the field, the same way made-for-kids is.
- [x] The Channel settings, Post a video and post detail pages show the field with its title and description.
- [x] When the field is mandatory, the MCP lists it as an option the AI must send.
- [x] Tests go through the Worker boundary and the Connector contract suite. `npm run check` passes.
