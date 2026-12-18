# yt-mcp

Upload videos to your YouTube channels from an AI assistant (Claude Code or any MCP client), with a dashboard to watch them go. It runs on your own machine, in Docker, under `wrangler dev`: nothing is deployed to Cloudflare, nothing is billed, and your Google logins stay inside the container.

- **Several channels, one list.** Sign in with as many Google accounts as you like. Each YouTube channel is listed once, even when two sign-ins reach it, and yt-mcp falls back to the other sign-in if one stops working.
- **You decide what the AI fills in.** For each channel, choose which fields are mandatory (title always is; description, tags, visibility, made for kids, category and custom thumbnail are up to you). The AI sees only those. Everything else takes the channel's defaults.
- **Pause a channel** to hide it from the AI. Its posts are hidden from the AI too, but stay in the dashboard.
- **Uploads go straight to YouTube.** They are resumable, so a slow connection or a restart picks up where it stopped. Schedule a release in YouTube Studio if you need one.
- **No storage bill.** Videos are kept on your disk, in a Docker volume, only until YouTube has them.

It's a stripped copy of [Fanout](https://github.com/MyNewWish/fanout). The v1 spec and tickets are in [.scratch/v1/](.scratch/v1/).

## 1. Run it

You need only Docker: no Node and no packages on your machine.

```sh
git clone <this repo> yt-mcp && cd yt-mcp
docker build -t yt-mcp .
```

Make two keys and keep them **outside** the repo folder, where AI tools working in the repo can't read them:

```sh
mkdir -p ~/.config/yt-mcp
{ echo "ENCRYPTION_KEY=$(docker run --rm yt-mcp node scripts/generate-key.mjs)"
  echo "MCP_KEY=$(docker run --rm yt-mcp node scripts/generate-key.mjs)"; } > ~/.config/yt-mcp/keys.env
chmod 600 ~/.config/yt-mcp/keys.env
```

- `ENCRYPTION_KEY` encrypts the Google logins and your Google Cloud client secret. Keep a copy: with a different key, saved logins can't be read and you connect again.
- `MCP_KEY` is the password AI clients send to `/mcp`.

Start it:

```sh
docker compose --env-file ~/.config/yt-mcp/keys.env up -d
```

Open http://localhost:8787. The port is published on 127.0.0.1 only, so other machines on your network can't reach it. Everything yt-mcp saves (the database, videos waiting to upload, upload progress) lives in the `yt-mcp-data` volume and survives `docker compose down` and `up`. `docker compose down -v` deletes it.

The image is about 650 MB (Node and wrangler's local runtime).

Nothing contacts Cloudflare: there is no `wrangler login`, telemetry is off, and wrangler's update check and Local Explorer are turned off in the image. The only outside service the container talks to is Google, to sign in and upload.

## 2. Set up YouTube

YouTube uploads go through your own Google Cloud project. It's free and takes about 20 minutes. In the dashboard, open **Connectors › YouTube**: the wizard walks you through it with your URLs filled in. The same steps are in [docs/connectors/youtube.md](docs/connectors/youtube.md). In short:

1. Create a Google Cloud project and enable the **YouTube Data API v3**.
2. Set up the consent screen as **External**, and add your Google accounts as test users.
3. Create a **Web application** OAuth client with the redirect URI `http://localhost:8787/oauth/youtube/callback`, and paste its client ID and secret into the wizard.

What Google imposes:

- **Uploads are private until your project passes YouTube's API audit.** Videos from an unaudited project are locked to private, whatever visibility you choose. Make them public by hand in YouTube Studio, or apply for the audit ([YouTube API Services audit form](https://support.google.com/youtube/contact/yt_api_form)).
- **Daily quota.** Each Google Cloud project gets 100 uploads a day, plus 10,000 quota units for everything else (a custom thumbnail uses 50). Every channel using that project shares it, and it resets at midnight Pacific time. A post that would go over fails before it starts and says when the quota resets; press **Try again** after that. Check the current figures on [YouTube's quota page](https://developers.google.com/youtube/v3/determine_quota_cost).
- **Testing logins expire.** While the consent screen is in Testing, Google logins expire after 7 days. yt-mcp warns you, and you reconnect in one click. Publish the app (In production) to keep logins.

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

Add the server to Claude Code with the `MCP_KEY` from your keys file. On your machine:

```sh
claude mcp add --transport http yt-mcp http://localhost:8787/mcp --header "Authorization: Bearer <MCP_KEY>"
```

From inside a devcontainer or another container, use `host.docker.internal` instead of `localhost`:

```sh
claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp --header "Authorization: Bearer <MCP_KEY>"
```

On Linux without Docker Desktop, start that container with `--add-host=host.docker.internal:host-gateway`. Upload URLs use the host name the client called, so the assistant's `curl -T video.mp4 <uploadUrl>` works from the container too.

Then ask, for example: *"Upload ~/videos/rye.mp4 to my Bakery channel, titled 'Rye day'."* The assistant lists the channels, uploads the file, posts it, and can check `list_posted_media` until it's done. Retry a failed post from the dashboard's **Posts** page.

`post_media` returns right away and the upload to YouTube runs inside yt-mcp, so a long upload doesn't hit the MCP client's tool timeout. Only the assistant's own `curl` of the file takes as long as the file needs.

### Keep the keys away from the AI

The MCP key lets an assistant post to your channels, and nothing more. The Google logins are encrypted with `ENCRYPTION_KEY` inside the container's volume. They stay out of reach only while:

- the devcontainer (or wherever the assistant runs) has **no Docker socket**: with it, the assistant could read the container's environment or the volume;
- the volume and `~/.config/yt-mcp/keys.env` are **not mounted** into it.

## Develop

In a devcontainer with Node 22.22 or newer:

```sh
cp .dev.vars.example .dev.vars   # set both keys: npm run generate-key
npm ci
npm run dev                      # http://localhost:8787
npm run check                    # lint, typecheck, tests, build, dry-run bundle
```

Read [CLAUDE.md](CLAUDE.md), [CODING_STANDARDS.md](CODING_STANDARDS.md) and [GLOSSARY.md](GLOSSARY.md) first. It runs only locally: never add a Cloudflare deploy, `wrangler login` or anything billed.

## License

[AGPL-3.0-only](LICENSE).
