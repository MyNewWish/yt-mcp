# yt-mcp

Upload videos to your YouTube channels from an AI assistant (Claude Code or any MCP client), with a dashboard to watch them go. It runs on your own machine, in Docker, under `wrangler dev`: nothing is deployed to Cloudflare, nothing is billed, and your Google logins stay inside the container.

- **Several channels, one list.** Sign in with as many Google accounts as you like. Each YouTube channel is listed once, even when two sign-ins reach it, and yt-mcp falls back to the other sign-in if one stops working.
- **You decide what the AI fills in.** For each channel, choose which fields are mandatory (title always is; description, tags, visibility, made for kids, category and custom thumbnail are up to you). The AI sees only those. Everything else takes the channel's defaults.
- **Pause a channel** to hide it from the AI. Its posts are hidden from the AI too, but stay in the dashboard.
- **Uploads go straight to YouTube.** They are resumable, so a slow connection or a restart picks up where it stopped. Schedule a release in YouTube Studio if you need one.
- **Only you get in.** Sign in with Google or GitHub, for the dashboard and for each AI client, or choose no sign-in on a machine where that's fine.
- **No storage bill.** Videos are kept on your disk, in a Docker volume, only until YouTube has them.

It's a stripped copy of [Fanout](https://github.com/MyNewWish/fanout). Specs and tickets are in [.scratch/](.scratch/): v1, and v1.1 (no key files; Google, GitHub or no sign-in).

## 1. Run it

You need only Docker: no Node, no packages and no keys to make.

```sh
git clone <this repo> yt-mcp && cd yt-mcp
docker compose up -d --build
```

Open http://localhost:8787. The port is published on 127.0.0.1 only, so other machines on your network can't reach it. Everything yt-mcp saves (the database, its encryption key, videos waiting to upload, upload progress) lives in the `yt-mcp-data` volume and survives `docker compose down` and `up`. `docker compose down -v` deletes it.

### Or run the published image, without cloning

Each release is published to GitHub's container registry, for Intel and arm64 (Apple Silicon) machines:

```sh
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

While the repository is private, the image is too: run `docker login ghcr.io` first with a GitHub token that has `read:packages`. Read the setup code with `docker logs yt-mcp | grep "setup code"`, and pass `-e ENCRYPTION_KEY=...` or `-e YT_MCP_SETUP=1` the same way compose does. To update: `docker pull ghcr.io/mynewwish/yt-mcp:latest`, then `docker rm -f yt-mcp` and the same `docker run`; the volume keeps your data.

The image is about 650 MB (Node and wrangler's local runtime).

Nothing contacts Cloudflare: there is no `wrangler login`, telemetry is off, and wrangler's update check and Local Explorer are turned off in the image. The only outside service the container talks to is Google, to sign in and upload.

## 2. Set it up

The first visit opens the setup page. You do it once.

1. **The setup code.** yt-mcp printed it to its log. Read it with:

   ```sh
   docker compose logs yt-mcp | grep "setup code"   # or: docker logs yt-mcp | grep "setup code"
   ```

   Only someone who can read Docker's logs can set yt-mcp up, so an AI that can reach the port can't take setup over.

2. **Your Google OAuth client.** One client serves YouTube uploads and, if you choose it, sign-in. It's free and takes about 20 minutes; the steps are in [docs/connectors/youtube.md](docs/connectors/youtube.md). In short:
   1. Create a Google Cloud project and enable the **YouTube Data API v3**.
   2. Set up the consent screen as **External**, and add your Google accounts as test users.
   3. Create a **Web application** OAuth client with both redirect URIs the setup page shows (`http://localhost:8787/oauth/youtube/callback` and `http://localhost:8787/auth/google/callback`), and paste its client ID and secret.

3. **How people get in.** Choose one:
   - **Sign in with Google** (and, optionally, **GitHub**: create an OAuth App under GitHub *Settings › Developer settings* with the callback URL the page shows). List the emails allowed in. The dashboard and every AI client then need a sign-in by one of them. **Recommended**, above all when an AI runs in a container that can reach the port.
   - **No sign-in.** The dashboard and `/mcp` are open to anything that can reach port 8787 on this machine, including an AI in your devcontainer. Choose it only when that's fine with you.

   You can change this later in **Settings**.

yt-mcp makes its own encryption key on first start and keeps it in the volume, where it encrypts your Google logins and client secrets. To keep the key outside the volume instead, set `ENCRYPTION_KEY` in the container's environment (`ENCRYPTION_KEY=... docker compose up -d`, a 32+ character random value) before saving anything, and keep it: a different key later means connecting everything again.

What Google imposes:

- **Uploads are private until your project passes YouTube's API audit.** Videos from an unaudited project are locked to private, whatever visibility you choose. Make them public by hand in YouTube Studio, or apply for the audit ([YouTube API Services audit form](https://support.google.com/youtube/contact/yt_api_form)).
- **Daily quota.** Each Google Cloud project gets 100 uploads a day, plus 10,000 quota units for everything else (a custom thumbnail uses 50). Every channel using that project shares it, and it resets at midnight Pacific time. A post that would go over fails before it starts and says when the quota resets; press **Try again** after that. Check the current figures on [YouTube's quota page](https://developers.google.com/youtube/v3/determine_quota_cost).
- **Testing logins expire.** While the consent screen is in Testing, Google logins expire after 7 days. yt-mcp warns you, and you reconnect in one click. Publish the app (In production) to keep logins.

### Reset the setup

**Set up again, keeping everything** (a wrong or lost email, a deleted Google client, or to change how people get in when you can't sign in). Your channels, posts and uploads stay.

```sh
YT_MCP_SETUP=1 docker compose up -d          # restarts with setup open and a new code
docker compose logs yt-mcp | grep "setup code"
```

Open http://localhost:8787, enter the new code and save the setup page again. Then start normally, so a later restart doesn't reopen setup:

```sh
docker compose up -d
```

With the published image, do the same with `docker rm -f yt-mcp` and your `docker run` command plus `-e YT_MCP_SETUP=1`, then once more without it.

**Start over from nothing.** This deletes every channel, post, upload, sign-in and the encryption key:

```sh
docker compose down -v                       # or: docker rm -f yt-mcp && docker volume rm yt-mcp-data
docker compose up -d
```

If you can still sign in, you don't need either: change the allowed emails, the GitHub app and the sign-in choice in **Settings**.

## 3. Connect your channels

Open **Channels** and choose **Connect a channel**. Sign in with a Google account: every channel it manages appears. Repeat for each Google account.

Open a channel's settings to choose:

- which **fields are mandatory**, and the **defaults** for the rest (for example: tags mandatory; visibility unlisted, not made for kids);
- **Paused**, to hide it from the AI.

## 4. Connect Claude Code

yt-mcp offers four MCP tools:

| Tool | What it does |
| --- | --- |
| `list_channels` | The channels you didn't pause, each with its mandatory fields and their limits. |
| `create_media_upload` | A one-time URL to `PUT` a video or thumbnail to. No size limit beyond YouTube's 256 GB. |
| `post_media` | Uploads an uploaded video to one channel, right away; returns at once with status `uploading`. To send the same video to another channel, post it again before the first post finishes (the file is deleted once every post using it is done). |
| `list_posted_media` | Your posts, newest first, with status, YouTube link and errors. |

Add the server to Claude Code. MCP runs over HTTP only. On your machine:

```sh
claude mcp add --transport http yt-mcp http://localhost:8787/mcp
```

From inside a devcontainer or another container, use `host.docker.internal` instead of `localhost`:

```sh
claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp
```

On Linux without Docker Desktop, start that container with `--add-host=host.docker.internal:host-gateway`. Upload URLs use the host name the client called, so the assistant's `curl -T video.mp4 <uploadUrl>` works from the container too.

- **With sign-in,** the first tool call makes Claude Code open a browser (run `/mcp` in Claude Code if it doesn't). Sign in on the yt-mcp page with an allowed email and approve the client. Approval happens on `http://localhost:8787` even when Claude Code called `host.docker.internal`. Approved clients are listed in **Settings**, where you can revoke one.
- **With no sign-in,** there is nothing to approve: the tools work at once.

Then ask, for example: *"Upload ~/videos/rye.mp4 to my Bakery channel, titled 'Rye day'."* The assistant lists the channels, uploads the file, posts it, and can check `list_posted_media` until it's done. Retry a failed post from the dashboard's **Posts** page.

You can also post without an AI: **Post a video** in the dashboard uploads a file, lets you pick channels and fill their mandatory fields, and posts it the same way.

`post_media` returns right away and the upload to YouTube runs inside yt-mcp, so a long upload doesn't hit the MCP client's tool timeout. Only the assistant's own `curl` of the file takes as long as the file needs.

### Keep your logins away from the AI

With sign-in, an approved AI client can post to your channels, and nothing more. The Google logins are encrypted inside the container's volume, with the key kept there too. They stay out of reach only while:

- the devcontainer (or wherever the assistant runs) has **no Docker socket**: with it, the assistant could read the container's environment, its logs (and so the setup code) or the volume;
- the volume is **not mounted** into it.

## Develop

In a devcontainer with Node 22.22 or newer:

```sh
npm ci
npm run dev                      # http://localhost:8787; the setup code is in this output
npm run check                    # lint, typecheck, tests, build, dry-run bundle
```

Read [CLAUDE.md](CLAUDE.md), [CODING_STANDARDS.md](CODING_STANDARDS.md) and [GLOSSARY.md](GLOSSARY.md) first. It runs only locally: never add a Cloudflare deploy, `wrangler login` or anything billed.

## License

[AGPL-3.0-only](LICENSE).
