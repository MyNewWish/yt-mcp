# yt-mcp

A local YouTube uploader for several channels, driven from a dashboard or an AI assistant over MCP. It runs on your own machine under `wrangler dev`: nothing is deployed to Cloudflare and nothing is billed.

Built as a stripped copy of [Fanout](https://github.com/MyNewWish/fanout). The v1 spec and tickets are in [.scratch/v1/](.scratch/v1/).

## Run it locally

```sh
cp .dev.vars.example .dev.vars   # then set ENCRYPTION_KEY: npm run generate-key
npm ci
npm run dev
```

Open http://localhost:8787. The full guide (Docker, the Google Cloud app, connecting the MCP) comes with ticket 12.
