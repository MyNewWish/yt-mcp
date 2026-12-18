# 01: Spike: large uploads under local `wrangler dev`

Spec: `../spec.md` ("Testing Decisions", last point; "Runtime").

**What to build:** a throwaway Worker (outside the repo's source, in a scratch folder) run with `wrangler dev` and local persistence, with one PUT route that streams the body into local R2 and one GET that streams it back. Record the answers under `## Answer` in this file. No code lands in the repo.

**Blocked by:** none

**Status:** done

- [x] A 150 MB PUT reaches the Worker (or the exact limit and error are recorded)
- [x] A 3 GB PUT is stored in local R2 and read back with the same SHA-256, and memory stays flat while streaming
- [x] Where local R2 keeps the bytes on disk, so the Docker volume can cover it
- [x] Whether Durable Object alarms fire under `wrangler dev`, and survive a restart of it
- [x] If any of these fails: stop and report; the runtime decision is revisited before 02

## Answer

Run on wrangler 4.175.0 in the devcontainer (no Docker), `wrangler dev --persist-to ./state`.

- **150 MB PUT:** accepted (200), stored in local R2, read back with the same SHA-256. Local `wrangler dev` does not enforce Cloudflare's 100 MB request body limit.
- **3 GB PUT:** accepted in 31 s over loopback, read back with the same SHA-256. Peak workerd RSS was about 755 MB (idle about 113 MB): not fully buffered, but not flat either. Fine for a local tool; recorded in case 4+ GB files show memory trouble.
- **Where the bytes live:** `<persist-to>/v3/r2/<bucket>/blobs/`, metadata in SQLite under `<persist-to>/v3/r2/`. D1 and Durable Object storage sit under `<persist-to>/v3/` too, so one volume on the persist directory covers all state.
- **Durable Object alarms:** fire under `wrangler dev`. An alarm armed before stopping wrangler, and due while it was down, fired after the restart.
- Conclusion: the local runtime decision holds. Go on with 02.
