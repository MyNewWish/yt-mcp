# Fanout

English | [简体中文](README.zh-CN.md)

A lightweight alternative to [Postiz](https://postiz.com) and [TryPost](https://trypost.it), without the complex setup: no server, no Docker, no database to run. One click deploys it to your own Cloudflare account.

A self-hosted social media scheduler that runs on your own Cloudflare account, on the free plan. Write a post once and send it to many accounts on Bluesky, X, LinkedIn (your profile and Company Pages), Threads, Instagram, Facebook Pages, Facebook Business Pages, TikTok and YouTube, from the dashboard or from an AI assistant over MCP.

- Schedule posts or send them now, with images and video, to several accounts on each network.
- Fanout keeps to each network's limits: it waits rather than go over, and tells you why.
- Failed posts retry three times, then show in the dashboard (and by email, if you set it up). **Try again** makes one more attempt.
- Only the email addresses you allow can sign in, with GitHub or Google.
- AI assistants such as Claude connect at `https://<your-fanout>/mcp` and ask you to approve them in the browser.
- The **Activity** page shows what you, and the AI assistants you approved, did in Fanout: sign-ins and every change, kept for 90 days.
- Fanout checks its own configuration and says exactly which variable is wrong and how to fix it (see [Configuration](#configuration)).

> **Status: v2.0, tested with real accounts on Facebook, LinkedIn and YouTube.** It was deployed with the Deploy button and posted text, images and videos to real personal and company accounts (see [What's been tested](#whats-been-tested)). The other networks pass their automated tests (431 of them, against fake versions of each network) but haven't posted to a real account yet.
>
> Fanout was specified, designed and built almost entirely by Claude Code, with a human only making decisions and clicking through the networks' developer consoles: [how v0.1.0 was built](docs/how-it-was-built.md) in one day, [how v1.1 was built](docs/how-v1.1-was-built.md), a security-hardening release, in about an hour and a half, and [how v2.0 was built](docs/how-v2.0-was-built.md), the first real-world deployment and Company Pages.

| Posts | Accounts | Providers |
|---|---|---|
| ![The Posts page: five posted Posts to LinkedIn, Facebook Pages, Facebook Business Pages and YouTube](docs/images/v2.0-posts.png) | ![The Accounts page: connected LinkedIn, Facebook Page, Facebook Business Page and two YouTube channels](docs/images/v2.0-accounts.png) | ![The Providers page: ten networks, each with its developer-app status](docs/images/v2.0-providers.png) |

## What's been tested

"Tested" means posted from a deployed Fanout to a real account; everything else is covered only by the automated tests.

| Network | Real-world status | What was checked |
|---|---|---|
| Facebook Pages | Tested | Text posts and a post with an image, to a Page you own yourself |
| Facebook Business Pages | Tested | A text post to a Page owned by a Business portfolio |
| LinkedIn (personal) | Tested | Text posts and a post with an image, to a personal profile |
| LinkedIn Pages | Tested | Posting as a Company Page |
| YouTube | Tested | Video uploads to two channels |
| X | Not tested | The developer app is set up, but X charges for every post from prepaid credits, so no real post was sent |
| Bluesky | Not tested | |
| Threads | Not tested | |
| Instagram | Not tested | |
| TikTok | Not tested | |

| Feature | Real-world status |
|---|---|
| Deploy button, setting secrets after deploy | Tested |
| Sign-in with Google | Tested |
| Media upload, and deleting Media once it's published | Tested |
| Token expiry warnings (YouTube's 7-day logins) | Tested |
| MCP server with Claude as the AI assistant | Tested |
| Notification emails | Not tested |

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MyNewWish/fanout)

The button forks this repo into your GitHub account and deploys it to your Cloudflare account on the Workers Free plan. It creates the D1 database, R2 bucket and KV namespace for you and asks for nothing: every secret is added afterwards (see [After deploying](#after-deploying)).

**Before you click: enable R2.** Open **dash.cloudflare.com › R2 Object Storage** once and enable it. It's $0 within the free tier, but Cloudflare asks for a payment method, and until R2 is enabled the deploy fails with `R2 bucket 'fanout-media' not found`. R2 keeps working past its free tier and bills the extra rather than stopping, so Fanout refuses uploads once stored Media reaches **1 GB** by default; raise it with the `MEDIA_STORAGE_LIMIT_GB` secret when you need more. Fanout also deletes Media once it's published.

### Or from a terminal

You need Node 22.22 or later and a free Cloudflare account.

```sh
git clone https://github.com/MyNewWish/fanout.git
cd fanout
npm install
npm run setup
```

`npm run setup` logs you in to Cloudflare, asks which email addresses may sign in, deploys, and saves the secrets. It creates a D1 database, an R2 bucket and a KV namespace on your account. Run it again any time; it never replaces your encryption key.

### After deploying

1. **Secrets.** Open your Fanout's URL. Until it's set up, it shows a setup page listing what's missing. In the Cloudflare dashboard, under **Workers & Pages › fanout › Settings › Variables and Secrets**, add these. Choose **Type: Secret** for `ENCRYPTION_KEY` and the sign-in app secret (`AUTH_GITHUB_SECRET` or `AUTH_GOOGLE_SECRET`), so they stay hidden. The others can be **Text**. Deploys keep both kinds:
   - **`ALLOWED_EMAILS`**: who may sign in, separated by commas (not semicolons or new lines).
   - **`ENCRYPTION_KEY`**: a random key of at least 32 characters. It protects every saved login and Provider App secret and signs Media links. The setup page offers one, made in your browser, with a **Copy** button. With the repo cloned, `npm run generate-key` makes one too (any OS), or use `openssl rand -base64 32`. Keep it safe: changing it later means reconnecting each Account and saving each Provider App again. If it changes by mistake, putting the old key back fixes everything.
   - **A sign-in app**: the setup page shows the exact callback URLs and the steps to create a GitHub or Google sign-in app. Save its ID and secret as `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET` (or `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`).

   Until `ALLOWED_EMAILS`, `ENCRYPTION_KEY` and a sign-in app are all set, nobody can sign in: a new instance is locked, not open.
2. **Networks.** Sign in and open **Providers**. Each network has a step-by-step guide for creating its developer app, with your URLs filled in. Then connect your accounts.
3. **Notification emails (optional).** With a domain on Cloudflare, see **Settings › Notification emails** and [Configuration](#configuration).
4. **Check it.** `npm run smoke -- https://<your-fanout>` checks the dashboard, the sign-in wall and the MCP server. With `FANOUT_SESSION` (your session cookie, `name=value`) it also authorises an MCP client and revokes it again. With `BLUESKY_HANDLE` and `BLUESKY_APP_PASSWORD` for a test account, it also publishes one post.

### Deploying again

Deploy as often as you like. Later deploys reuse the D1 database, the R2 bucket, the KV namespace and the Durable Objects with their data, and keep your secrets. The Worker upgrades the database itself on the first request after a deploy (and on each cron run): it applies only the migrations not yet recorded in the database's `d1_migrations` table, each exactly once.

### If a deploy fails

- **`R2 bucket 'fanout-media' not found`**: R2 isn't enabled yet. Enable it under **R2 Object Storage**, create a bucket named `fanout-media` there if the retry still fails, then retry the deployment.
- **`The KV Namespace "fanout-oauth-kv" already exists`**: a first deploy failed after creating the namespace but before the Worker was uploaded, so the retry can't tell the namespace is its own. Delete `fanout-oauth-kv` under **Storage & Databases › KV** (it's empty, because the Worker never ran), or run `npx wrangler kv namespace delete --namespace-id <its id>`, then retry. Don't put its ID into `wrangler.jsonc`. After one successful deploy this can't happen again.

Updates: pull the latest code and deploy again. The database upgrades itself on the first request.

## Configuration

Fanout is configured with Worker variables and secrets (all set after the first deploy, in the Cloudflare dashboard, under **Workers & Pages › fanout › Settings › Variables and Secrets**) and the bindings in `wrangler.jsonc`. It checks all of them on every request and every cron run. Each **configuration problem** names the variable, says what's wrong and how to fix it, and is either:

- **blocking**: shown on the public setup page, which is all your Fanout shows until it's fixed, and nobody can sign in; or
- **a warning**: shown in a banner in the dashboard, to signed-in users only, while Fanout keeps running.

Every problem is also logged in Workers Logs, prefixed with `fanout config:`, once per Worker instance and on each cron run. Messages and logs name variables, never their values.

| Name | Required | Format | When it's wrong | Where Fanout reports it |
|---|---|---|---|---|
| `ALLOWED_EMAILS` | Yes, set after the first deploy | Email addresses separated by commas | Empty, separated by `;` or new lines, or an entry that isn't an email address: blocking, because nobody could sign in | Setup page, log |
| `ENCRYPTION_KEY` | Yes, set after the first deploy | At least 32 random characters, from the setup page, `npm run generate-key` or `openssl rand -base64 32` | Missing: blocking. Too short: blocking on a fresh instance, a warning once Accounts or Provider Apps are saved (changing it means reconnecting them) | Setup page or banner, log |
| `ENCRYPTION_KEY` (changed) | | The key the saved data was encrypted with | Saved logins and Provider App secrets can't be read: blocking. Deliveries fail with that reason and one Notification is raised. Put the previous key back to fix it, or start over as the message explains | Setup page, Notification, Post detail, log |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | One complete pair, GitHub or Google | The Client ID and a client secret of a GitHub OAuth App | No complete pair: blocking. Only one half set: blocking if Google isn't set up, otherwise a warning (the GitHub button is hidden). Rejected by GitHub (wrong secret or callback URL): the sign-in page says so and names both variables | Setup page or banner, sign-in page, log |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | One complete pair, GitHub or Google | The client ID and secret of a Google OAuth client of type Web application | As for GitHub | Setup page or banner, sign-in page, log |
| `EMAIL` binding | No, for Notification emails | `"send_email": [{ "name": "EMAIL" }]` in `wrangler.jsonc` | Set without `EMAIL_FROM`, or the reverse: a warning, and Notification emails are off | Banner, log |
| `EMAIL_FROM` | No, for Notification emails | A sender address on a domain onboarded to Cloudflare Email Service | Not an email address, or set without the `EMAIL` binding: a warning | Banner, log |
| `NOTIFY_EMAILS` | No | Email addresses separated by commas; without it, Notification emails go to `ALLOWED_EMAILS` | Separated by `;` or new lines, or an entry that isn't an email address: a warning | Banner, log |
| `MEDIA_STORAGE_LIMIT_GB` | No (default 1) | How much stored Media Fanout accepts, in GB, such as `5`. Uploads that would pass it are refused before anything is stored; **Settings › Media storage** shows usage. Raise it once you've tried Fanout out | Not a positive number: a warning, and the default applies. Above R2's free 10 GB: a warning, because R2 bills for storage past its free tier | Banner, log |
| `DB`, `MEDIA`, `OAUTH_KV`, `DELIVERY`, `ACCOUNT`, `ASSETS` bindings | Yes | As in the repository's `wrangler.jsonc` | Missing: blocking | Setup page, log |

When the sign-in app is rejected, the log also has GitHub's or Google's own error code, such as `incorrect_client_credentials` or `redirect_uri_mismatch`.

## Providers

Each network needs its own developer app, which you create once. The dashboard's **Providers** page walks you through it with your URLs filled in. The same steps are in [docs/providers](docs/providers/README.md).

## Develop

```sh
cp .dev.vars.example .dev.vars   # then fill it in
npm run dev                      # builds the dashboard and runs the Worker on http://localhost:8787
npm run check                    # typecheck, tests, build and a dry-run bundle, as CI runs them
```

Locally, wrangler simulates D1, R2, KV and the Durable Objects, keeping their data in SQLite files under `.wrangler/state/`; delete that folder to start fresh.

| Folder | What's in it |
|---|---|
| `worker/` | The Cloudflare Worker: API, scheduler, Providers, MCP server |
| `web/` | The dashboard (React, Tailwind, Vite) |
| `shared/` | Types and constants both sides use |
| `migrations/` | Database migrations, applied by the Worker on the first request after a deploy |
| `scripts/` | The guided setup and `npm run generate-key` |
| `docs/providers/` | Provider setup guides, generated from each Provider's guide data by `npm run docs` |

Read [CODING_STANDARDS.md](CODING_STANDARDS.md) and [GLOSSARY.md](GLOSSARY.md) before changing code. Every source file starts with the license header in section 8 of the standards.

## Contributing

Every source file starts with the license header in section 8 of [CODING_STANDARDS.md](CODING_STANDARDS.md); `npm run lint` (part of `npm run check` and CI) fails when one is missing. The Provider docs are generated: after changing a Provider's guide, run `npm run docs`, or the tests fail. Contributions are accepted under the same AGPL-3.0 license.

Releases: **Actions › Promote to release › Run workflow** fast-forwards the `release` branch to `main` (or to a tag such as `v2.0`). The project's own Cloudflare deployment builds from `release`, so merging to `main` no longer deploys it. Forks deployed with the button still build from `main`.

## How it was built

Fanout was built by Claude Code (Opus 5.5). A human asked questions, made decisions, and clicked through the networks' developer consoles; Claude wrote the spec, the tickets, every line of code, the tests and the docs, and opened and merged every pull request.

| Release | What it added | Automation | Claude active time | Wall time | Human messages | Claude tokens (output / cache reads) | Claude cost |
|---|---|---|---|---|---|---|---|
| [v0.1.0](docs/how-it-was-built.md) | The whole app: 8 networks, dashboard, scheduler, MCP server | Spec, 25 tickets, code and review all by Claude; 14 tickets in a row with no human message | about 6 h | 17.5 h | about 10 that made a decision | 1.2 M / 200.4 M | $91.03 |
| [v1.1](docs/how-v1.1-was-built.md) | Security hardening: Activity log, configuration checks | Security scan, 2 specs, 7 tickets by up to 3 parallel agents, two-axis review | 41 min (plus 69 min of subagents in parallel) | 1 h 20 min | 15 | 311 k / 43.9 M | $18.56 |
| [v2.0](docs/how-v2.0-was-built.md) | First real deployment, Company Pages, 1 GB Media limit | Every bug found in real use was diagnosed, fixed, tested and merged by Claude; the human did the console work | about 2 h 40 min (plus 18 min of subagents) | about 7.5 h | 52, mostly questions and pasted errors | 195 k / 40 M | about $15–18 (estimated from tokens) |
| **Total** | 10 networks, 431 automated tests | No code written by a human | **about 9.5 h** | **about 26 h** | **about 77** | **about 1.7 M / 284 M** | **about $125–128** |

## License

Copyright (c) 2026 [MyNewWish LLC](https://mynewwish.com). Licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
