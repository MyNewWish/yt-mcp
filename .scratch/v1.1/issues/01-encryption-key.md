# 01: The encryption key is made on first start

Spec: `../spec.md` (stories 1–3; "Encryption key").

**What to build:** `ENCRYPTION_KEY` optional. Without it, the Worker makes a key on first use, keeps it in the settings table and uses it everywhere (fetch, Durable Objects, maintenance). With it, the environment's key wins. The key check and key-mismatch handling stay. `wrangler.jsonc` `secrets.required` keeps only what is still required. `compose.yaml` stops requiring `ENCRYPTION_KEY`.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] A fresh start with no `ENCRYPTION_KEY` saves a Connector App and reads it back after a restart
- [ ] With `ENCRYPTION_KEY` set, that key is used; changing it afterwards is reported as a key mismatch
- [ ] Durable Object alarms (uploads, renewals, maintenance) decrypt with the same key
