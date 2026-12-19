# 01: Node storage behind the same bindings

**What to build:** yt-mcp's storage gets real Node implementations, keeping the shapes the app already uses: the database binding, the MCP OAuth KV and the media bucket. The database is `node:sqlite` in a file in the data folder, with write-ahead logging on. The KV is an SQLite table with expiry and prefix listing. Media is files in the data folder: an incoming upload streams to a `.part` file and is renamed when complete, and an upload larger than the free disk space (or YouTube's 256 GB) is refused before writing. The test doubles for these three are replaced by the real implementations on a temporary data folder. The Worker build keeps working; nothing else changes yet. This is the expand step of the spec's platform swap.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [x] The database binding runs on `node:sqlite` in a file under a given data folder: prepared statements with bound values, first, all, run, and a batch in one transaction; an empty batch is an error, as in D1
- [x] The OAuth KV runs on an SQLite table: get, put with expiry, delete, prefix listing with cursor; expired keys read as missing
- [x] Media is stored as files named by Media id; a `PUT` cut short leaves no Media and no file but at most a `.part` that housekeeping can remove
- [x] An upload larger than the free disk space is refused with a clear error before any byte is written
- [x] The test harness builds its environment from these on a temporary folder; the D1, KV and R2 doubles are deleted
- [x] New tests: an interrupted `PUT` leaves no Media; a too-large upload is refused; a KV key past its expiry is gone
- [x] `npm run check` passes, including the wrangler dry-run bundle

## Comments

- The implementations are in `worker/storage/`: `SqliteDatabase` (D1-shaped, WAL on), `SqliteKV` (its own `oauth_kv` table in the same database file, created by the binding rather than a migration, because the Worker gets its KV from Cloudflare), and `MediaFolder` (R2-shaped). The test env uses `<tmp>/yt-mcp.db` and `<tmp>/media/`; ticket 02 should open the same layout under `DATA_DIR`.
- Media keys are now the Media id (`med_…`) and `<id>.webp` for its thumbnail, so files are named by id. `MediaFolder` refuses any key with a slash or a leading dot.
- `MediaFolder` installs a Node `FixedLengthStream` that errors unless exactly the declared bytes arrive (so a short body fails like a broken one), and remembers the declared length so `put` can check free disk space first. The refusal is a `MediaRejectedError`, so the routes answer 400 with the message.
- Fixed on the way: `putStream` left the pipe's rejection unhandled when the put failed; on Node that would crash the server.
- A failed put removes its `.part` itself (each put has its own `<key>.<uuid>.part`); `.part` files are left only if the process dies mid-write. Removing those, and expired `oauth_kv` rows, is housekeeping's job (ticket 06); expired rows already read as missing.
- `TestDatabase` (in `worker/testing/fake-env.ts`) extends the real database with `failNext` and D1's 100-parameter cap; drop the cap with the Worker (ticket 07).
- The KV expiry test goes through Settings: a client idle past 30 days is no longer listed. An access-token test couldn't show KV expiry, since workers-oauth-provider checks token expiry itself.
- `tsconfig.json` now includes Node types beside the Workers types; `worker/testing/node-sqlite.d.ts` is gone. Test data folders sit under one temp folder that `worker/testing/global-setup.ts` removes after the run.
