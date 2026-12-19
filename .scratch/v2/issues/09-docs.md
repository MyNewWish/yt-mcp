# 09: Docs for v2

**What to build:** The docs describe yt-mcp v2 as a Node server in Docker. The README's three ways to run stay, with an "Upgrading from v1" note (run setup again and reconnect Google; old Posts are gone), the image size, and what happens when an upload is interrupted (Try again uploads from the start). CLAUDE.md names the seams (the app's fetch on a real SQLite database and a temporary folder, and the Connector contract suite), keeps the migrations rule, and says yt-mcp runs only locally as a Node server in Docker. CODING_STANDARDS drops Workers-specific rules. GLOSSARY removes Step, and updates Attempt (no automatic retries), Media (kept in the data folder until every Post using it has uploaded) and Configuration problem (environment variable or data folder). The YouTube connector doc matches the official-library upload.

**Blocked by:** 07

**Status:** ready-for-agent

- [x] No doc mentions wrangler, Durable Objects, D1, R2, KV or resumable uploads as current behaviour (history in `.scratch/v1*` stays)
- [x] The README has the upgrading note and the restart behaviour
- [x] GLOSSARY, CLAUDE.md and CODING_STANDARDS match the code

## Comments

- Done: README (features line, image size, Upgrading from v1, Look inside with the data layout and `docker exec -it yt-mcp sh`, Develop with dev/check/start), CLAUDE.md (seams, migration runner wording, runs-only-locally rule, `.scratch/v2/`), CODING_STANDARDS (Step, StepResult, StepContext, RETRY_POLICY, runAt, D1 and "Worker entry" gone), GLOSSARY ("yt-mcp has one" Connector; Step, Attempt, Media and Configuration problem were already done in 04/07). `docs/connectors/youtube.md` is generated and already says nothing of resuming; `docs/agents/` doesn't mention Workers.
- Open: the README says "under 180 MB" from the spec's target; replace with 08's measured size once the image is built.
- Open: `.gitignore` still lists `.dev.vars` (harmless). Activity's IP still comes from `cf-connecting-ip` (07's open note).
