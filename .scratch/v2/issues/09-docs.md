# 09: Docs for v2

**What to build:** The docs describe yt-mcp v2 as a Node server in Docker. The README's three ways to run stay, with an "Upgrading from v1" note (run setup again and reconnect Google; old Posts are gone), the image size, and what happens when an upload is interrupted (Try again uploads from the start). CLAUDE.md names the seams (the app's fetch on a real SQLite database and a temporary folder, and the Connector contract suite), keeps the migrations rule, and says yt-mcp runs only locally as a Node server in Docker. CODING_STANDARDS drops Workers-specific rules. GLOSSARY removes Step, and updates Attempt (no automatic retries), Media (kept in the data folder until every Post using it has uploaded) and Configuration problem (environment variable or data folder). The YouTube connector doc matches the official-library upload.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] No doc mentions wrangler, Durable Objects, D1, R2, KV or resumable uploads as current behaviour (history in `.scratch/v1*` stays)
- [ ] The README has the upgrading note and the restart behaviour
- [ ] GLOSSARY, CLAUDE.md and CODING_STANDARDS match the code
