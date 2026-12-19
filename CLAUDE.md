# CLAUDE.md

yt-mcp: a local, Docker-run YouTube uploader with an MCP, built as a stripped copy of Fanout.

- Follow [CODING_STANDARDS.md](CODING_STANDARDS.md) and use the words in [GLOSSARY.md](GLOSSARY.md). Every source file starts with the license header (standards section 8).
- `npm run check` must pass before a commit: license headers, typecheck, tests, the dashboard build and the server bundle.
- Tests sit next to the code. They go through two seams only: the Worker boundary (`worker/index.ts` with the doubles in `worker/testing/`) and the Connector contract suite.
- A new migration is a new numbered file in `migrations/` plus a line in `worker/db/migration-list.ts`. Never edit a released migration.
  The Worker splits files more strictly than wrangler: each statement ends with `;` at the end of its line, `--` comments take whole lines, and no statement contains `;` (so no triggers).
- It runs only locally, in Docker under `wrangler dev`. Never add a Cloudflare deploy, `wrangler login` or anything billed.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`; v1's spec and tickets are in `.scratch/v1/`, v1.1's (no key files; Google or GitHub sign-in) in `.scratch/v1.1/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, created lazily. See `docs/agents/domain.md`.
