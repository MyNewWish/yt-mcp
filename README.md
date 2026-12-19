# yt-mcp

English | [简体中文](README.zh-CN.md)

Upload videos to your YouTube channels from an AI assistant (Claude Code or any MCP client), or from its dashboard. It runs on your machine in Docker: nothing is deployed, nothing is billed, and your Google logins stay inside the container.

- **Several channels, one list,** across as many Google accounts as you like.
- **You choose what the AI fills in:** per channel, the mandatory fields and the defaults for the rest. Pause a channel to hide it from the AI.
- **Uploads run inside yt-mcp,** two at a time, so the AI doesn't wait. An upload cut short by a restart or a dropped connection fails; **Try again** uploads it from the start.
- **Only you get in:** sign in with Google or GitHub, or choose no sign-in.

**Watch how to install and use it** (opens on YouTube):

[![How to install and use yt-mcp: video on YouTube](docs/video-thumbnail.svg)](https://www.youtube.com/watch?v=rVcf_DGHLw4)

## 1. Run it

You need only Docker; the image is about 55 MB to download, about 153 MB (amd64) or 161 MB (arm64) unpacked. Pick one way and keep using it, with its own update command. (Way 1 keeps its data in a different volume from Ways 2 and 3.)

### Way 1: docker run

```sh
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
docker logs yt-mcp | grep "setup code"
```

Update:

```sh
docker pull ghcr.io/mynewwish/yt-mcp:latest
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

### Way 2: docker compose with the published image

```sh
mkdir yt-mcp && cd yt-mcp
curl -O https://raw.githubusercontent.com/MyNewWish/yt-mcp/main/compose.yaml
docker compose up -d
docker compose logs yt-mcp | grep "setup code"
```

Update, from that folder:

```sh
docker compose pull
docker compose up -d
```

### Way 3: build from source

```sh
git clone https://github.com/MyNewWish/yt-mcp && cd yt-mcp
docker compose -f compose.dev.yaml up -d --build
docker compose -f compose.dev.yaml logs yt-mcp | grep "setup code"
```

Update, from the clone:

```sh
git pull
docker compose -f compose.dev.yaml up -d --build
```

## 2. Set it up

Open http://localhost:8787. The first visit opens the setup page:

1. **The setup code**, from the log command of your way above.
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

### Upgrading from v1

v2 doesn't read v1's data. On a v1 volume it starts fresh: run setup again with the new setup code from the log, then reconnect your Google channels. Your v1 Posts are gone.

### Reset the setup

If you can still sign in, change emails, GitHub and the sign-in choice in **Settings**. If you can't, reopen setup with `YT_MCP_SETUP=1`; your channels and posts stay. Save the setup page with the new code, then start normally again so a restart doesn't reopen setup.

Way 1:

```sh
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data -e YT_MCP_SETUP=1 ghcr.io/mynewwish/yt-mcp:latest
docker logs yt-mcp | grep "setup code"
# after saving setup:
docker rm -f yt-mcp
docker run -d --name yt-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 -v yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:latest
```

Way 2:

```sh
YT_MCP_SETUP=1 docker compose up -d
docker compose logs yt-mcp | grep "setup code"
# after saving setup:
docker compose up -d
```

Way 3:

```sh
YT_MCP_SETUP=1 docker compose -f compose.dev.yaml up -d
docker compose -f compose.dev.yaml logs yt-mcp | grep "setup code"
# after saving setup:
docker compose -f compose.dev.yaml up -d
```

To start over from nothing (deletes every channel, post and login):

- Way 1: `docker rm -f yt-mcp && docker volume rm yt-mcp-data`
- Way 2: `docker compose down -v`
- Way 3: `docker compose -f compose.dev.yaml down -v`

### Encryption key

yt-mcp makes its own key on first start and keeps it in the volume. To keep it outside instead, set `ENCRYPTION_KEY` (32+ random characters) before saving anything: `-e ENCRYPTION_KEY=...` in Way 1, `ENCRYPTION_KEY=... docker compose ...` in Ways 2 and 3, and keep it: a different key later means connecting everything again.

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

The container talks only to Google: no telemetry, no update checks.

### Look inside

All data is in the volume: the database `/data/yt-mcp.db` and the uploaded files in `/data/media/`. A video or image is deleted once every Post using it has uploaded, or 7 days after its upload once no Post is still waiting or uploading it; its small preview stays for the dashboard. For a shell: `docker exec -it yt-mcp sh`.

### Develop

```sh
npm ci
npm run dev      # the server on http://localhost:8787, data in .data/; the setup code is in this output
npm run check    # license headers, typecheck, tests, dashboard build, server bundle
npm run start    # run the bundle from npm run check, as the image does
```

Read [CLAUDE.md](CLAUDE.md), [CODING_STANDARDS.md](CODING_STANDARDS.md) and [GLOSSARY.md](GLOSSARY.md) first. It's a stripped copy of [Fanout](https://github.com/MyNewWish/fanout); specs are in [.scratch/](.scratch/).

## License

[AGPL-3.0-only](LICENSE).
