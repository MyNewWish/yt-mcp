# CLAUDE.md

yt-mcp: a local, Docker-run YouTube uploader with an MCP, built as a stripped copy of Fanout.

- Follow [CODING_STANDARDS.md](CODING_STANDARDS.md) and use the words in [GLOSSARY.md](GLOSSARY.md). Every source file starts with the license header (standards section 8).
- `npm run check` must pass before a commit: license headers, typecheck, tests, the dashboard build and the server bundle.
- Tests sit next to the code. They go through two seams only. Seam 1 is the app as the Node server builds it: `openEnv`/`prepareDataFolder` then the app's fetch (`fetchApp` in `worker/testing/fake-env.ts`), on a real SQLite database and a temporary data folder, with the fake networks in `worker/testing/`. Tests may call those start-up functions (and `serveApp`/`stopServer` for the server itself); nothing private. Seam 2 is the Connector contract suite.
- A new migration is a new numbered file in `migrations/` plus a line in `worker/db/migration-list.ts`. Never edit a released migration.
  The migration runner splits files strictly: each statement ends with `;` at the end of its line, `--` comments take whole lines, and no statement contains `;` (so no triggers).
- It runs only locally, as a Node server in Docker. Never add a cloud deploy, a Cloudflare service or anything billed.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`; v1's spec and tickets are in `.scratch/v1/`, v1.1's (no key files; Google or GitHub sign-in) in `.scratch/v1.1/`, v2's (a Node server instead of a Worker) in `.scratch/v2/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, created lazily. See `docs/agents/domain.md`.
