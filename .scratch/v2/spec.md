# v2: Node only, no wrangler; a small image

**Status:** ready-for-agent

## Problem Statement

yt-mcp runs as a Cloudflare Worker under `wrangler dev`, only because it started as a copy of Fanout. On a local machine that costs a lot and buys nothing:

- The image is about 560 MB unpacked (about 165 MB to download), even with a separate build stage. wrangler and its workerd runtime alone are about 300 MB.
- The app depends on Cloudflare's local emulation of D1, R2, KV and Durable Objects. The owner can't look at the data with ordinary tools, and wrangler's quirks have to be worked around (which environment variables it reads, its Local Explorer, its telemetry and update checks).
- The YouTube upload is hand-written against Google's REST protocol rather than Google's official library.

## Solution

yt-mcp v2.0.0 is a plain Node server:

- **Storage:** an SQLite database and a folder of files, both in the `/data` volume.
- **YouTube:** Google's official libraries, `google-auth-library` and `@googleapis/youtube`.
- **Image:** two stages. The runtime holds only one bundled server file and the built dashboard on Google's distroless Node 24 image, in its debug variant so `docker exec -it yt-mcp sh` gives a shell. About 150–170 MB unpacked.

Everything the owner sees stays the same, except that an interrupted upload starts again from the beginning instead of resuming:

- The `docker run` and compose commands, port 8787 and the `/data` volume.
- `ENCRYPTION_KEY` and `YT_MCP_SETUP`, and the setup code in the log.
- The dashboard, the four MCP tools, sign-in, Activity, Notifications and configuration checks.

v2 doesn't read v1's data. After upgrading, the owner runs setup again and reconnects Google.

## User Stories

1. As the owner, I want the yt-mcp image to be as small as possible, so that pulling and updating it is quick and uses little disk.
2. As the owner, I want the image to hold no build tools, no npm packages folder and no wrangler, so that there is less to download and less to patch.
3. As the owner, I want a shell in the running container (`docker exec -it yt-mcp sh`), so that I can look at files and processes when something goes wrong.
4. As the owner, I want the container to run as a non-root user, so that a bug in yt-mcp can't act as root inside the container.
5. As the owner, I want the same `docker run` command, compose files, port and volume path as v1, so that the README's three ways to run still work.
6. As the owner, I want `ENCRYPTION_KEY` and `YT_MCP_SETUP` to work as before, so that I can keep the key outside the volume and reopen setup.
7. As the owner, I want the setup code printed in the log on first start as before, so that only someone who can read Docker's logs can set yt-mcp up.
8. As the owner, I want all of yt-mcp's data in one SQLite file and one media folder inside `/data`, so that I can back it up, inspect it or delete it with ordinary tools.
9. As the owner, I want nothing in the container to contact Cloudflare, so that no telemetry or update check leaves my machine.
10. As the owner, I want the release notes to say that v2 starts fresh, so that I know to run setup again and reconnect Google after upgrading.
11. As the owner, I want to connect a Google account and see every Channel it manages, as in v1, so that I can post to all my channels.
12. As the owner, I want my Google logins kept encrypted and renewed when due, so that posting keeps working without me.
13. As the owner, I want a warning before a Testing-mode Google login expires, so that I can reconnect in time.
14. As the AI, I want `create_media_upload` to give me a one-time URL to `PUT` a video or thumbnail to, as in v1, so that I can send files of any size.
15. As the AI, I want a half-sent file never to be posted, so that an interrupted `PUT` can't produce a broken video.
16. As the AI, I want a file larger than the free disk space refused before it's written, so that I get a clear error instead of a full disk.
17. As the AI, I want `post_media` to return at once while the upload runs inside yt-mcp, as in v1, so that a long upload doesn't hit my tool timeout.
18. As the AI, I want `list_channels`, `post_media` and `list_posted_media` to answer exactly as in v1, so that my instructions and prompts keep working.
19. As the owner, I want each Post uploaded with Google's official YouTube library, so that Google's maintained code handles the API rather than hand-written protocol code.
20. As the owner, I want at most two uploads running at once, with the rest waiting in line, so that several slow uploads don't starve each other.
21. As the owner, I want a failed upload to fail its Post with the reason, so that I know what went wrong.
22. As the owner, I want no automatic retries, so that a failing upload doesn't silently use up the day's 100 uploads.
23. As the owner, I want **Try again** on a failed Post to upload the video again from the start, so that I can recover from a dropped connection.
24. As the owner, I want a Post that was uploading when the container stopped to show as failed, saying it was interrupted by a restart, so that I know to press Try again.
25. As the owner, I want a Post refused before it starts when the day's quota is used up, as in v1, so that I don't waste an attempt.
26. As the owner, I want a custom thumbnail set after YouTube finishes processing the video, as in v1, so that Shorts get their thumbnail too.
27. As the owner, I want the video to stay up even when its thumbnail is refused or the wait is interrupted, with a note on the Post, so that a thumbnail problem never loses a video.
28. As the owner, I want a video or thumbnail file deleted as soon as every Post using it has uploaded, so that videos don't fill my disk.
29. As the owner, I want a failed Post to keep its file, so that Try again has something to upload.
30. As the owner, I want files no Post finished with deleted after 7 days, so that forgotten uploads don't stay forever.
31. As the owner, I want old Activity pruned after 90 days as in v1, so that the database doesn't grow without bound.
32. As the owner, I want the dashboard's Post a video page, Channels, Posts, Activity, Notifications and Settings to work as in v1, so that nothing I use goes away.
33. As the owner, I want sign-in with Google, GitHub or no sign-in to work as in v1, for the dashboard and for MCP clients, so that my access setup is unchanged.
34. As the owner, I want MCP clients to connect through OAuth as in v1 (Claude Code opens a browser and I approve it), so that no static key is needed.
35. As the owner, I want configuration problems (an unusable `/data`, a wrong `ENCRYPTION_KEY`) named with what to do, so that I can fix them without reading code.
36. As a developer, I want `npm run dev` to run the server with reload and the dashboard with vite, so that changes show at once.
37. As a developer, I want `npm run check` to typecheck, test and build without wrangler, so that one command still gates every commit.
38. As a developer, I want tests to run against a real SQLite database and a temporary folder, so that they test what really runs instead of fakes of Cloudflare.
39. As a developer, I want the Connector contract suite kept, so that the YouTube Connector is still checked against the contract every Connector must meet.
40. As a developer, I want the v2 work on a `v2` branch and the `latest` image unchanged until v2.0.0 is tagged, so that v1.3 users aren't moved before v2 works.

## Implementation Decisions

- **Same repo, major version.** v2.0.0 replaces the Worker. No Cloudflare code, wrangler config or wrangler dependency remains. The repo rule "never add a Cloudflare deploy, `wrangler login` or anything billed" becomes "runs only locally, as a Node server in Docker".
- **No migration from v1.** v1's volume layout (wrangler's D1, Durable Object and KV storage) isn't read. A v2 container on a v1 volume starts as a fresh install: it makes a new key, prints a setup code, and ignores wrangler's leftover folders. The release notes and README say so.
- **HTTP server.** Hono stays and is served by `@hono/node-server` on port 8787, on every interface inside the container. The routes, middleware, Host allowlist, sessions and security headers are kept. The built dashboard is served as static files, with the single-page fallback for unknown paths. The paths v1 sent to the Worker first (`/api`, `/auth`, `/media`, `/oauth`, `/authorize`, `/mcp`, `/.well-known`) are handled by the app before static files.
- **Database.** Node's built-in `node:sqlite`, one database file in `/data`.
  - A small database module offers what the code used from D1: prepared statements with bound values, first row, all rows, run, and a batch run in one transaction. The 166 database calls keep their shape.
  - The existing numbered SQL migrations and the migration runner are kept. They run once at start, not on the first request.
  - The rules for migration files stay: one statement per line ending in `;`, whole-line comments, and no `;` inside a statement.
  - Write-ahead logging is on, so the server and the scheduler don't block each other.
- **Media storage.** Files live in a media folder in `/data`, named by Media id.
  - An incoming `PUT` or dashboard upload streams to a `.part` file and is renamed when complete. A request cut short leaves no Media.
  - Before writing, the declared size is checked against free disk space and the 256 GB YouTube limit.
  - Media rows keep their current fields; only where the bytes live changes.
- **Media deletion.**
  - A Media's file is deleted when every Post using it has succeeded.
  - A failed Post keeps its Media, so Try again works.
  - The hourly housekeeping deletes Media whose Posts are all failed, or which no Post uses, once it is 7 days old. The Media row is marked deleted, as in v1.
- **Google libraries.**
  - `google-auth-library`'s OAuth2 client handles sign-in for both Connections and the dashboard's Google sign-in: the consent link, swapping the code for tokens, refreshing with the stored refresh token, and authorised requests.
  - `@googleapis/youtube` (not the 246 MB `googleapis`) handles listing Channels, `videos.insert`, processing checks and `thumbnails.set`.
  - Tokens stay encrypted with the existing crypto.
  - The libraries' HTTP calls must be interceptable in tests, so the fake Google servers keep working. Both libraries take a custom fetch or transporter; this ticket proves that first.
- **Uploading a Post: no resume.**
  - A Post's upload is one `videos.insert` call, streaming the file from disk, with the snippet and status built from its fields exactly as in v1.
  - On success the Post gets its YouTube id and link. On any error the Post fails with the reason mapped as in v1: quota, upload limit, needs reconnect, refused metadata, network.
  - There are no automatic retries. Try again makes a new Attempt that uploads from the start and counts one upload against the Budget.
  - The upload state v1 saved (session URL, byte offset, session count) and the 32 MB Steps are removed.
- **The Connector interface.** The step-based `publish` (returning wait or done with saved state) becomes one async publish that returns the YouTube id and link, or throws a Connector error.
  - Connections, Channel listing, field options, Budgets, allowance and token refresh keep their current shape.
  - The echo Connector used by tests and the contract suite follow the new shape.
- **The upload queue (replaces the Post Durable Object).**
  - One in-process queue runs at most 2 uploads at once, oldest first. `post_media` and the dashboard's POST create the Post as `uploading` and add it to the queue, then answer at once.
  - On start, any Post still `uploading` or waiting from before the restart is marked failed, with "Interrupted by a restart. Press Try again." The queue starts empty.
  - Try again re-checks the Post (Channel, Connection, Media present, Budget) and queues it again.
- **Thumbnail.** After the video is up, the same queued job checks processing every 30 seconds for up to 30 minutes, at 1 quota unit a check, then sets the thumbnail. A refusal, a timeout or a restart during the wait leaves the Post done, with a note that the thumbnail wasn't set. The thumbnail doesn't hold one of the two upload places while it waits.
- **Housekeeping (replaces the Connection and maintenance Durable Objects).** One timer runs once at start and then hourly. It renews Google logins that are due, records Testing-mode expiry warnings as Notifications, deletes Media as above, prunes Activity older than 90 days, and removes expired sessions and OAuth records.
- **MCP OAuth.** `@cloudflare/workers-oauth-provider` stays, run on Node:
  - Its one `cloudflare:workers` import is replaced at bundle time (and in tests) by a small local module.
  - Its KV store is an SQLite table with key, value, expiry and prefix listing.
  - The behaviour stays the same: 401 with discovery metadata, dynamic registration, consent page, revocation, translating `host.docker.internal`, and 404 for the OAuth paths in no-sign-in mode.
- **Configuration problems.** Checks about wrangler bindings go. New checks: `/data` must be writable, and the database must open and migrate. The existing `ENCRYPTION_KEY` checks stay.
- **Environment.** `ENCRYPTION_KEY` and `YT_MCP_SETUP` are read from the process environment. `PORT` defaults to 8787 and `DATA_DIR` to `/data`; neither is documented to users, but tests and development use them. The wrangler-specific variables (metrics, Local Explorer, banner) are removed.
- **Graceful stop.** On SIGTERM the server stops taking requests and closes the database. Running uploads are not waited for; the next start marks them failed.
- **Image.**
  - Build stage: Node 24, `npm ci`, vite builds the dashboard, and esbuild bundles the server and all its packages into one ESM file for Node 24.
  - Runtime stage: `gcr.io/distroless/nodejs24-debian12:debug-nonroot`, holding the bundled server, the built dashboard and the migrations if they aren't bundled. `/data` is a volume owned by the non-root user, port 8787 is exposed, and the command runs Node on the bundle.
  - Target: under 180 MB unpacked.
- **Compose files and publishing.**
  - `compose.yaml` (published image) and `compose.dev.yaml` (build from source) keep their names, service, port and volume.
  - The GHCR workflow is unchanged apart from building the new Dockerfile, so `latest` moves only when `v2.0.0` is tagged.
- **Development.**
  - `npm run dev` runs the server with `tsx watch` and `DATA_DIR` in a local ignored folder, plus vite's dev server for the dashboard, which passes the server paths through.
  - `npm run check` runs the license header check, typecheck, tests, the vite build and the esbuild bundle.
- **Glossary.**
  - **Step** is removed.
  - **Attempt** becomes "one try at a Post: the first, and one per Try again; no automatic retries".
  - **Media** says "stored in the data folder until every Post using it has uploaded".
  - **Configuration problem** says "environment variable or data folder" instead of "binding".
- **Docs.** README, CLAUDE.md (seams, migrations rule, runs-only-locally rule), CODING_STANDARDS where it names Workers APIs, and the YouTube connector doc are updated. `.scratch/v1*` stays as history.

## Testing Decisions

- A good test drives yt-mcp from outside and checks what the owner or the AI would see: HTTP answers, MCP tool results, what the fake YouTube received, files in the data folder, and rows only where no API shows the result. It never checks private functions or call order.
- **Seam 1, the app boundary.** Tests build the Hono app with a real `node:sqlite` database and a temporary data folder, and call its `fetch` with Requests, as v1 tests call the Worker. The fake Google and GitHub servers stay, plugged into the Google libraries' fetch or transporter. Upload queue and housekeeping runs are triggered directly by the test, through the same helpers that replace v1's alarm runners. The fake D1, R2, KV, Durable Object and Cloudflare-module stand-ins are deleted.
- **Seam 2, the Connector contract suite.** It is kept, adapted to the single-call publish.
- **What's covered:**
  - Every v1 behaviour test that still applies, ported to the new seam: setup, sign-in, open access, MCP OAuth, tools, field settings, dashboard posting, Activity, Notifications, Budgets, configuration problems, time zone.
  - New: half-sent `PUT`s leave no Media; files too large for the disk are refused; files are deleted after success and kept after failure; the 7-day cleanup; at most 2 uploads at once; uploads interrupted by a restart are marked failed; Try again uploads from the start; a thumbnail is set after processing and its failure leaves the Post done with a note; the migration runner on a fresh database.
- **Removed tests:** resumable sessions, byte offsets, session expiry and Step scheduling.
- **Prior art:** the v1 tests in `worker/**/*.test.ts` and the doubles in `worker/testing/`; `posting-harness`, `fake-youtube`, `sign-in` and `mcp-client` carry over.
- **The image is checked by hand before the tag:** it builds for amd64 and arm64, it's under 180 MB unpacked, `docker exec -it yt-mcp sh` works, and setup, connect, post and thumbnail all work against real YouTube.

## Out of Scope

- Resuming an interrupted upload, within a run or after a restart. It may come back later as hand-written resumable upload code around the official library's auth.
- Importing v1 data.
- Automatic retries.
- Any Connector other than YouTube.
- Deploying anywhere but local Docker; any Cloudflare service.
- A health-check endpoint or Docker `HEALTHCHECK` (distroless debug has only BusyBox `wget`).
- Raising the concurrency of 2, or making it configurable.

## Further Notes

- Measured and estimated sizes:
  - **Today:** the `main` image is about 165 MB compressed, with a 302 MB wrangler layer and a 157 MB Node layer on Debian slim.
  - **Distroless Node 24:** about 53 MB compressed; its unpacked size is estimated at 140–165 MB, since no source publishes it.
- Google's Node libraries don't do resumable uploads: googleapis-common sends media as `multipart` or `media`, and no official library offers a YouTube session URI. That's why resume is out of scope rather than a library option.
- `node:sqlite` needs no flag on Node 24. A warning that it is experimental may print at start. Silence it only if it's still there in the Node version the image uses.
- `workers-oauth-provider` on Node is the riskiest part: write its ticket first after the database, and fall back to `oidc-provider` if the shim grows past a small module.
