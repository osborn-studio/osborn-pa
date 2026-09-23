## Verdict: PASS with limitations — no P0

No path in either file touches production infrastructure. Environment is scrubbed to `PATH/HOME/TMPDIR` before every spawn, so no inherited `SUPABASE_*`/service credentials can leak into the Next dev server or Brain; all endpoints are `127.0.0.1` ephemeral ports; the app tree is copied to `/tmp` (excluding `node_modules`, `.next`, `.git`, `.env*`) so the real working tree is never written; the Brain checkout is read-only (`git rev-parse` plus module imports, with all stores under `/tmp/pa-s34-*`). Real business APIs *are* exercised: `/api/knowledge-bridge`, `/api/knowledge-read`, `/api/knowledge-brain` run as unchanged Next routes against a real PostgREST → real PostgreSQL, and the outbox/cursor assertions read actual SQL state. Only auth is adapted, correctly scoped and labeled as such.

### P1

1. **`external_model_calls: 0` is asserted by construction, not measured.** In `walkthrough-brain.mjs`, `globalThis.fetch` is overridden *after* the dynamic `import()`s of the Brain modules, so any module that captured `fetch` at import time is unaffected; the override also does not cover `node:http(s)`, raw sockets, or child processes. In `walkthrough-reader.mjs` there is no Node-side egress restriction at all — the Playwright `context.route` guard covers browser traffic only, not the Next server process. The field belongs in the record as a *design constraint*, not as evidence. Either rename it (e.g. `external_model_calls_attempted_observed`) or install the deny hook before imports and extend it to `http/https/net`.

2. **`method: 'Real Next Reader/API + PostgREST 16.3 + PostgreSQL 17'` records unverified versions.** The PostgREST binary is an arbitrary operator-supplied argv path and its version is never captured; PG 17 is inferred from a hardcoded Homebrew path. Capture `postgrest --version` and `select version()` into `walkthrough.json` rather than hardcoding the string.

3. **`saved_urls` is hand-authored DDL in the harness, not a migration, and has no RLS.** The canonical tables come from `scripts/migrations/*`, but `saved_urls` is defined inline with no row-level security and no policies, while table grants go to `service_role` only (`grant all on saved_urls,... to service_role`). So the tenant-isolation path is not exercised, and harness schema can silently drift from production. The evidence supports "routes work against real PG", not "authorization/isolation verified" — state that limitation explicitly, and prefer sourcing `saved_urls` from its migration.

### P2 (actionable)

- `blocked` (aborted cross-origin requests) is recorded but never asserted; a real external call would be silently aborted and the run would still report `passed`. Add `assert.deepEqual(blocked, [])` or classify allowed vs. unexpected origins.
- `authorization.recipients[i]` is indexed in parallel with `purposes` with no length/shape check — a short array yields an `undefined` recipient baked into a grant. Assert `recipients.length === purposes.length` and that each is a non-empty string.
- `logs.brain = brain('result')` captures stdout only; `execFileSync` inherits stderr, so Brain diagnostics are lost from the artifact. Pass `stdio:['ignore','pipe','pipe']` and concatenate both.
- The `auth.uid()` definition is built by `.replace()`-patching a SQL template string; a whitespace change silently no-ops the patch and leaves the uncast version. Write the intended function body directly.
- Hardcoded PG port `55441`: harmless today (unix-socket-only, socket dir is per-run), but it defeats concurrent runs and invites confusion. Use an ephemeral port like the other services.
- `brain-input.json`'s `checkout` is only validated as absolute; add a guard that it is not the PA repo root, mirroring the `/tmp/pa-s34-` guard on `root`.
- The workdir (synthetic material, screenshots, session cookie payload, JWTs) persists under `/tmp` with no retention note. Record intended cleanup/retention in `walkthrough.json`.
- Cookie name `sb-127-auth-token` is hardcoded against the host-derived scheme; a host/config change makes the browser fall through to anon. Derive it from the configured URL, or assert the session was adopted before the first UI step.

### Labeling

Framing in both files is accurate as written: the session adapter is described as a local signed-session adapter and is not counted as production auth coverage, `change_reason` and `authorization` disclaim independent human research judgment, and the Alpha candidate reason states "no real investment thesis." The `checks` strings are pushed only after their corresponding assertions, so each is earned — with the caveat that "restart replay" means a fresh `bun` process against the same on-disk store, not a full service restart; consider wording it that way.

No material content or generated artifacts were reviewed; this covers orchestration code only, and I ran nothing.
