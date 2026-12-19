# yt-mcp

Upload videos to your YouTube channels from an AI assistant (Claude Code or any MCP client), or from its dashboard. It runs on your machine in Docker: nothing is deployed, nothing is billed, and your Google logins stay inside the container.

- **Several channels, one list,** across as many Google accounts as you like.
- **You choose what the AI fills in:** per channel, the mandatory fields and the defaults for the rest. Pause a channel to hide it from the AI.
- **Resumable uploads** straight to YouTube, so a slow connection or a restart picks up where it stopped.
- **Only you get in:** sign in with Google or GitHub, or choose no sign-in.

## 1. Run it

You need only Docker.

```sh
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

Or with compose: download [compose.yaml](compose.yaml) and run `docker compose up -d`. To build from a clone instead: `docker compose -f compose.dev.yaml up -d --build`.

Open http://localhost:8787. Your data lives in a Docker volume.

To update: `docker pull ghcr.io/mynewwish/yt-mcp:latest`, `docker rm -f yt-mcp`, then the same `docker run`. With compose: `docker compose pull && docker compose up -d`.

## 2. Set it up

The first visit opens the setup page:

1. **The setup code**, from the log: `docker logs yt-mcp | grep "setup code"` (or `docker compose logs yt-mcp | grep "setup code"`).
2. **A Google OAuth client** for YouTube uploads and sign-in. It's free and takes about 20 minutes: see [docs/connectors/youtube.md](docs/connectors/youtube.md). Add both redirect URIs the setup page shows.
3. **How people get in:** Google (and optionally GitHub) with a list of allowed emails, or no sign-in. Sign-in is recommended when an AI in a container can reach the port.

## 3. Connect your channels

In **Channels**, choose **Connect a channel** and sign in with a Google account; every channel it manages appears. Open a channel to set its mandatory fields, defaults, or pause it.

## 4. Connect Claude Code

```sh
claude mcp add --transport http yt-mcp http://localhost:8787/mcp
# from a devcontainer or other container:
claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp
```

With sign-in, Claude Code opens a browser the first time (or run `/mcp`): sign in and approve it. Then ask, for example: *"Upload ~/videos/rye.mp4 to my Bakery channel, titled 'Rye day'."*

To post without an AI, use **Post a video** in the dashboard.

## Advanced

### Reset the setup

If you can still sign in, change emails, GitHub and the sign-in choice in **Settings**. If you can't, reopen setup; your channels and posts stay:

```sh
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data -e YT_MCP_SETUP=1 ghcr.io/mynewwish/yt-mcp:latest
docker logs yt-mcp | grep "setup code"
```

Save the setup page with the new code, then run it again without `-e YT_MCP_SETUP=1` so a restart doesn't reopen setup. With compose: `YT_MCP_SETUP=1 docker compose up -d`, then `docker compose up -d`.

To start over from nothing (deletes every channel, post and login): `docker rm -f yt-mcp && docker volume rm yt-mcp-data` (with compose: `docker compose down -v`).

### Encryption key

yt-mcp makes its own key on first start and keeps it in the volume. To keep it outside instead, pass `-e ENCRYPTION_KEY=<32+ random characters>` before saving anything, and keep it: a different key later means connecting everything again.

### What Google imposes

- **Private until audited.** Uploads from an unaudited Google Cloud project are locked to private. Publish them in YouTube Studio, or apply for the [YouTube API audit](https://support.google.com/youtube/contact/yt_api_form).
- **Daily quota:** 100 uploads a day per project, shared by its channels, reset at midnight Pacific. A post over it fails before it starts; press **Try again** later.
- **Testing logins expire** after 7 days while the consent screen is in Testing. Reconnect in one click, or publish the app.

### MCP tools

| Tool | What it does |
| --- | --- |
| `list_channels` | Channels not paused, with their mandatory fields. |
| `create_media_upload` | A one-time URL to `PUT` a video or thumbnail to. |
| `post_media` | Posts an uploaded video to one channel; the upload runs in yt-mcp, so it doesn't hit the client's timeout. |
| `list_posted_media` | Your posts, with status, YouTube link and errors. |

On Linux without Docker Desktop, start the AI's container with `--add-host=host.docker.internal:host-gateway`.

### Keep your logins away from the AI

An approved AI client can post, and nothing more, as long as its container has **no Docker socket** and the **volume isn't mounted** into it. With either, it could read the key, the logs (and the setup code) or the volume.

Nothing contacts Cloudflare: no `wrangler login`, telemetry off. The container talks only to Google.

### Develop

```sh
npm ci
npm run dev      # http://localhost:8787; the setup code is in this output
npm run check    # typecheck, tests, build, dry-run bundle
```

Read [CLAUDE.md](CLAUDE.md), [CODING_STANDARDS.md](CODING_STANDARDS.md) and [GLOSSARY.md](GLOSSARY.md) first. It's a stripped copy of [Fanout](https://github.com/MyNewWish/fanout); specs are in [.scratch/](.scratch/).

## License

[AGPL-3.0-only](LICENSE).
