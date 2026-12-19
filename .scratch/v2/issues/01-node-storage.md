# 01: Node storage behind the same bindings

**What to build:** yt-mcp's storage gets real Node implementations, keeping the shapes the app already uses: the database binding, the MCP OAuth KV and the media bucket. The database is `node:sqlite` in a file in the data folder, with write-ahead logging on. The KV is an SQLite table with expiry and prefix listing. Media is files in the data folder: an incoming upload streams to a `.part` file and is renamed when complete, and an upload larger than the free disk space (or YouTube's 256 GB) is refused before writing. The test doubles for these three are replaced by the real implementations on a temporary data folder. The Worker build keeps working; nothing else changes yet. This is the expand step of the spec's platform swap.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] The database binding runs on `node:sqlite` in a file under a given data folder: prepared statements with bound values, first, all, run, and a batch in one transaction; an empty batch is an error, as in D1
- [ ] The OAuth KV runs on an SQLite table: get, put with expiry, delete, prefix listing with cursor; expired keys read as missing
- [ ] Media is stored as files named by Media id; a `PUT` cut short leaves no Media and no file but at most a `.part` that housekeeping can remove
- [ ] An upload larger than the free disk space is refused with a clear error before any byte is written
- [ ] The test harness builds its environment from these on a temporary folder; the D1, KV and R2 doubles are deleted
- [ ] New tests: an interrupted `PUT` leaves no Media; a too-large upload is refused; a KV key past its expiry is gone
- [ ] `npm run check` passes, including the wrangler dry-run bundle
