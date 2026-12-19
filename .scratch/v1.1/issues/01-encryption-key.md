# 01: The encryption key is made on first start

Spec: `../spec.md` (stories 1–3; "Encryption key").

**What to build:** `ENCRYPTION_KEY` optional. Without it, the Worker makes a key on first use, keeps it in the settings table and uses it everywhere (fetch, Durable Objects, maintenance). With it, the environment's key wins. The key check and key-mismatch handling stay. `wrangler.jsonc` `secrets.required` keeps only what is still required. `compose.yaml` stops requiring `ENCRYPTION_KEY`.

**Blocked by:** none

**Status:** done

- [x] A fresh start with no `ENCRYPTION_KEY` saves a Connector App and reads it back after a restart
- [x] With `ENCRYPTION_KEY` set, that key is used; changing it afterwards is reported as a key mismatch
- [x] Durable Object alarms (uploads, renewals, maintenance) decrypt with the same key

## Notes

- `ensureEncryptionKey(env)` (worker/config/encryption-key.ts) runs after migrating at every entry: the fetch middleware, `/mcp`, the Post object's alarm, the Connection object's renewal and maintenance. It sets `env.ENCRYPTION_KEY` from the settings row `encryption_key`, making one the first time.
- wrangler reads from the environment only the keys declared in config, and `secrets.required` warns when one is missing. So `ENCRYPTION_KEY` is an empty `vars` entry, which `.dev.vars` or the process environment overrides with no warning. Checked with `wrangler dev` and no key set: ready, no warning.
- Removing an `ENCRYPTION_KEY` the data was saved with makes yt-mcp use its own key, and that is reported as a key mismatch. `encryption_key_missing` is gone. A weak key from the environment is still a problem.
