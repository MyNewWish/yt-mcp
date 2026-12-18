# yt-mcp v1: a local YouTube uploader with an MCP

Status: ready-for-agent

## Problem Statement

I manage several YouTube channels and want an AI assistant (Claude Code in a devcontainer) to upload videos to them. Fanout can do it, but for YouTube alone it is the wrong shape:

- My connection is slow. Fanout takes the whole video in one non-resumable PUT through Cloudflare, capped at 100 MB, and a drop near the end starts over.
- Media sits in R2, which keeps working past its free tier and bills the extra, so storage can cost money by accident.
- Fanout's scheduler, cron, other Providers (Connectors here) and multi-platform Composer are things I don't need: YouTube schedules releases itself.
- I don't want Node or unknown npm packages installed on my host, and I don't want Google tokens anywhere Claude or other tools on my machine can read them.

No existing Docker image offers a YouTube upload MCP for several channels.

## Solution

A new project, yt-mcp, built as a stripped copy of Fanout (same stack, layout, standards and dashboard look), YouTube only. It runs on my machine in Docker under `wrangler dev`: D1 and R2 are simulated on disk in a Docker volume, so nothing touches Cloudflare and nothing is billed. Google tokens live only in that volume. The dashboard and the MCP endpoint listen on 127.0.0.1; the devcontainer reaches the MCP at `host.docker.internal` with a bearer key.

The AI gets four tools: list the Channels, get an upload URL, post an uploaded video to a Channel (which uploads to YouTube immediately, resumably), and list what was posted. In the dashboard I connect Google sign-ins, pause Channels, and choose per Channel which fields are mandatory and what the defaults for the rest are. Only mandatory fields appear in the MCP.

## User Stories

### Running it

1. As the owner, I want to run yt-mcp with one `docker run` (or compose) command, so that nothing but Docker is installed on my host.
2. As the owner, I want all state (database, stored videos, Google tokens) in one named Docker volume, so that it survives container restarts and upgrades.
3. As the owner, I want the dashboard and MCP ports bound to 127.0.0.1, so that nothing on my network can reach them.
4. As the owner, I want no Cloudflare account, login or deploy, so that nothing can ever be billed.
5. As the owner, I want the Docker socket and the token volume to stay out of the devcontainer, so that Claude can use the MCP but cannot read my Google tokens.
6. As the owner, I want the dashboard to open without signing in on 127.0.0.1, so that a local tool has no extra login step.
7. As the owner, I want the MCP endpoint to require a bearer key I set when starting the container, so that only clients I configure can post.
8. As the owner, I want a clear startup error when the bearer key or encryption key is missing, so that I don't run it unprotected.

### Connecting Google and Channels

9. As the owner, I want to enter my Google Cloud Connector App (client ID and secret) in the dashboard with Fanout's setup guide, so that I can connect without editing files.
10. As the owner, I want to connect a Google sign-in (a Connection) from the dashboard through Google's consent screen, so that its Channels become available.
11. As the owner, I want every Channel a Connection can upload to listed after connecting, including Brand Account Channels, so that I manage them all from one place.
12. As the owner, I want to connect several Google sign-ins, so that Channels owned by different Google accounts are all available.
13. As the owner, I want a Channel managed by two Connections listed once, keyed by its YouTube channel id, so that the AI never sees duplicates.
14. As the owner, I want a Channel reached through several Connections to use the most recently connected working one, and fall back to the others when it is revoked, so that one revoked sign-in doesn't stop uploads.
15. As the owner, I want to disconnect a Connection, so that its tokens are deleted; Channels only it reached disappear and the others stay.
16. As the owner, I want a Channel whose every Connection needs reconnecting marked in the dashboard, so that I know to sign in again.

### Channel settings

17. As the owner, I want to pause a Channel, so that the AI can't post to it.
18. As the owner, I want a paused Channel left out of `list_channels`, so that the AI doesn't even know it exists.
19. As the owner, I want `post_media` to a paused Channel's id to fail with the same "Channel not found" as an unknown id, so that pausing truly hides it.
20. As the owner, I want posts to a paused Channel hidden from `list_posted_media`, so that paused means invisible across the whole MCP.
21. As the owner, I want paused Channels and their posts still shown in the dashboard, so that I keep the full picture.
22. As the owner, I want to resume a paused Channel, so that it reappears in the MCP.
23. As the owner, I want to choose per Channel which post fields are mandatory (title always is), so that each Channel's posts carry what I care about.
24. As the owner, I want to set per Channel defaults for every non-mandatory field (description, tags, visibility, made for kids, category), so that posts from the AI are still complete.
25. As the owner, I want the dashboard to reject a mandatory field without a sensible schema (for example a default that YouTube would refuse), so that settings can't produce failing posts.

### MCP tools

26. As the AI client, I want `list_channels` to return each unpaused Channel's id, name and the mandatory fields it needs, so that I know what to send.
27. As the AI client, I want `create_media_upload` to return a one-time PUT URL for a video of a given type and size, so that the video bytes travel over plain HTTP, not through the tool call.
28. As the AI client, I want the upload URL to accept files over 100 MB, so that real videos fit.
29. As the AI client, I want `post_media(mediaId, channelId, fields)` to accept exactly the Channel's mandatory fields and fill the rest from its defaults, so that the schema stays small.
30. As the AI client, I want a clear validation error naming each missing or invalid mandatory field, so that I can fix it and post again without re-uploading.
31. As the AI client, I want `post_media` to return right away with the post's id and status, so that a long upload on a slow link doesn't time out my tool call.
32. As the AI client, I want to post the same uploaded video to a second Channel, so that I don't send the bytes twice.
33. As the AI client, I want `list_posted_media` to list posts newest first with Channel, title, status (uploading, done, failed), YouTube video id and link, and error, so that I can report progress and results.
34. As the AI client, I want to filter `list_posted_media` by Channel, so that I can answer questions about one Channel.

### Uploading to YouTube

35. As the owner, I want a post to start uploading to YouTube immediately, so that there is no scheduler to configure.
36. As the owner, I want to set a release time through YouTube's own `publishAt` only if I ever need it, not through a yt-mcp scheduler, so that scheduling stays YouTube's job (not exposed in v1).
37. As the owner, I want uploads to YouTube to use the resumable protocol in chunks, so that a slow or dropped connection resumes instead of restarting.
38. As the owner, I want an interrupted upload to resume after a container restart, so that hours of upload aren't lost.
39. As the owner, I want automatic retries with backoff when YouTube or the network fails, so that transient errors fix themselves.
40. As the owner, I want a post that finally fails to show its error in the dashboard and in `list_posted_media`, so that I know what went wrong.
41. As the owner, I want to retry a failed post from the dashboard, so that I can try again after fixing the cause.
42. As the owner, I want the custom thumbnail, when a Channel's fields include one, set after processing like Fanout does, so that a refused thumbnail doesn't undo the upload.
43. As the owner, I want YouTube's daily quota tracked per Connector App like Fanout's Budgets, so that a post fails clearly rather than half-uploading when quota runs out.

### Stored videos

44. As the owner, I want a video's stored copy deleted once YouTube confirms the upload, so that my disk doesn't fill up.
45. As the owner, I want a failed post's video kept, so that a retry doesn't need a new upload.
46. As the owner, I want to delete a failed post's video from the dashboard, so that I can free the disk myself.
47. As the owner, I want no storage limit setting, so that local storage is bounded only by my disk.
48. As the owner, I want an uploaded video never posted to be deleted after its upload URL and a grace period expire, so that abandoned uploads don't pile up.

### Dashboard and records

49. As the owner, I want the dashboard to look and work like Fanout's, so that I already know it.
50. As the owner, I want a posts page listing every post with its status and YouTube link, so that I see what the AI did.
51. As the owner, I want the Activity log for dashboard and MCP actions, as in Fanout, so that I can see what each AI client did.
52. As the owner, I want configuration problems shown as in Fanout, so that a missing key or Connector App is explained.

## Implementation Decisions

- **Standards.** `CODING_STANDARDS.md`, `GLOSSARY.md` and `CLAUDE.md` in this repo apply to all code, adapted from Fanout's with the vocabulary below.
- **Starting point.** Copy Fanout without its git history, then delete: every Connector but YouTube, the scheduler and cron trigger, multi-Account posting and the Composer's multi-platform parts, Notifications by email, dashboard sign-in and the Allowlist, the media storage limit (`MEDIA_STORAGE_LIMIT_GB`, its check, warning and error), and the Deploy-to-Cloudflare setup script and README sections. Rename Provider to Connector everywhere (types, files, folders, API paths, UI text). Keep the stack (Worker, Hono, D1, R2, Durable Objects, React dashboard, MCP server), the testing seams and the dashboard styling.
- **Runtime.** A Docker image built on a glibc Node base (workerd needs glibc) that runs `wrangler dev` with local persistence in a named volume, ports published to 127.0.0.1 only. `ENCRYPTION_KEY` and an `MCP_KEY` bearer key come from container environment variables. No `wrangler login`; nothing is deployed.
- **MCP auth.** Fanout's OAuth server for MCP is replaced by a static bearer key compared in constant time. The dashboard has no sign-in; Activity entries record the dashboard or the MCP client as the actor without an email.
- **Glossary changes.** **Channel**: one YouTube channel, keyed by its YouTube channel id, the unit the AI posts to. **Connection**: one Google sign-in, holding encrypted tokens; it reaches one or more Channels. These replace Fanout's **Account**; Fanout's **Provider** is renamed **Connector**. **Post** is one video sent to one Channel; **Delivery** merges into Post since there is one target. **Media**, **Connector App**, **Budget**, **Step**, **Attempt**, **Activity** and **Configuration problem** keep Fanout's meaning.
- **Schema (new migration set, starting fresh).** Connections (encrypted tokens, needs-reconnect flag, connected at); Channels (YouTube channel id as key, name, paused flag, field settings); a Connection–Channel link table; Posts (Channel, Media, the resolved field values, status, YouTube video id, error, resumable session state); Media without a storage limit; Activity and Budgets as in Fanout.
- **Channel listing.** After a Connection connects, the YouTube API's list of the Channels it can manage is fetched and linked. Token choice for a Channel: the most recently connected Connection that doesn't need reconnecting.
- **Field settings.** Per Channel, a stored record of which of Fanout's YouTube fields (title, description, tags, visibility, made for kids, category, custom thumbnail) are mandatory and the defaults for the rest. Title is always mandatory. The validation rules stay those of Fanout's YouTube options schema. The MCP tool descriptions and `list_channels` expose each Channel's mandatory fields with their schema.
- **MCP tools (only these four).**
  - `list_channels()` → unpaused Channels: id, name, mandatory fields with type and limits.
  - `create_media_upload(type, sizeBytes, filename)` → mediaId, a one-time signed PUT URL, required headers, expiry (as Fanout's), with no 100 MB cap.
  - `post_media(mediaId, channelId, fields)` → postId and status `uploading`. Unknown or paused Channel: "Channel not found". Missing or extra fields: a validation error naming them. Media must exist and be a video.
  - `list_posted_media(channelId?, limit?, cursor?)` → Posts newest first, paused Channels' Posts excluded.
- **Why two steps (upload, then post).** Video bytes can't travel in an MCP tool call, so an HTTP PUT is needed either way. Keeping it a separate tool matches Fanout's MCP, lets a field error be fixed without re-uploading, and lets one video go to several Channels.
- **Publishing.** A Post runs Fanout's YouTube Connector Steps (resumable chunked upload, processing wait, optional thumbnail) on a Durable Object alarm started immediately, not by a cron scheduler. Session URL and offset are stored so a restart resumes. Retries keep Fanout's Attempt rules.
- **Media cleanup.** Deleted from R2 when the Post is done. Kept when it fails; deleted on dashboard request or when the failed Post is deleted. Media never posted is deleted after its upload link expires plus a grace period (run from the Durable Object alarm, no cron).

## Testing Decisions

- Good tests drive external behavior only: HTTP requests to the Worker and MCP tool calls in, responses, stored state visible through the API and fake YouTube HTTP calls out. No tests of internal helpers.
- Seams, as in Fanout, and no new ones: (1) the Worker boundary, the Worker's fetch entry with the doubles in its testing folder (fake D1, R2, KV, Durable Object state and a fake YouTube API); (2) the Connector contract suite, run against the YouTube Connector only.
- Tested modules: MCP tools (Channel listing and deduplication, paused hiding, mandatory-field schemas, validation errors, posting the same Media twice), Channel settings API, Connection connect/disconnect and token fallback, the upload route over 100 MB, Post publishing through resume and restart, Media cleanup.
- Prior art: Fanout's `worker/index.test.ts`, the MCP tool tests, the YouTube Connector tests and the media route tests.
- Before stripping, a spike verifies the runtime assumption: under `wrangler dev` in Docker, a PUT over 100 MB reaches the Worker and local R2 stores and streams a multi-GB object. If either fails, stop and revisit the runtime decision.

## Out of Scope

- Scheduling inside yt-mcp, and exposing `publishAt` in v1.
- Any Connector other than YouTube, and posting one video to several platforms.
- Deploying to Cloudflare, the Deploy button, `npm run setup`.
- Dashboard sign-in, the Allowlist and email Notifications.
- A media storage limit.
- Playlists, analytics, comments, deleting or editing YouTube videos, listing a Channel's full YouTube uploads.
- Reading video files from a mounted host folder (a Worker can't read the filesystem).
- Passing the YouTube API audit; until it passes, YouTube locks API uploads to private.

## Further Notes

- YouTube's default quota is 10,000 units a day per Google Cloud project, shared by every Channel; an upload costs about 1,600 (check the current figure), so roughly six uploads a day.
- The isolation of Google tokens holds only while the devcontainer has no Docker socket and no access to the volume.
- Check that `host.docker.internal` from the WSL2 devcontainer reaches a port the host binds to 127.0.0.1.
- Check Claude Code's MCP tool timeout to confirm that `post_media` returning right away is enough.
