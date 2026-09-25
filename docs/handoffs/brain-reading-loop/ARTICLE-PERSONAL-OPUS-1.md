# Claude CLI Opus 5.5 — first review

# Review: article personal notes

**Verdict: request changes.** The core design is sound. The DB-side privacy boundary holds, ownership checks leave no existence oracle, idempotent replay works, and PUTs are serialized. There are two concrete blockers, one conditional blocker, and some gaps I could not check from the files provided.

## Blockers

**B1. Some note text fails permanently, and the UI then locks the user out.**
Postgres `jsonb` rejects `\u0000` and lone UTF-16 surrogates (`"\ud800"`). Both pass `validNote`, and `JSON.stringify` emits them escaped. The RPC then fails with a Postgres error that isn't mapped, so the server returns `NOTES_UNAVAILABLE` (503).

On the client, a 503 counts as "uncertain." That disables the fieldset and keeps `pending.current`. "Retry the same save" repeats the same 503 forever, and there is no reload button because `loaded && !conflict`. The user cannot edit the text to fix it.

Fix:
- In `validNote`, reject note or keyword strings that contain `\u0000` or where `!s.isWellFormed()`. Return 400. Do the same check client-side before save.
- In the UI, always offer an escape from the uncertain state. For example, a "discard and reload (keep draft)" action that clears `pending`, calls `load(true)`, and treats the next save as a new event.

**B2. Reads take `FOR UPDATE` on `saved_urls`.**
Every GET row-locks the article. `FOR UPDATE` conflicts with `FOR KEY SHARE`, which is the lock Postgres takes on every FK insert referencing `saved_urls` (ledger, content, digest tables). It also conflicts with every enrichment update. The function sets no `lock_timeout`, so a long enrichment transaction can stall reads until the PostgREST statement timeout, and the result is 503s.

Fix:
- **GET:** no lock. Use one statement: `select n.* from saved_urls s left join note n on n.user_id=s.user_id and n.saved_id=s.id where s.id=p_saved and s.user_id=p_user`.
- **PUT:** use `FOR NO KEY UPDATE`. It still conflicts with itself, with `DELETE`, and with `user_id` updates, so the lost-update serialization and delete/ownership fencing stay intact. It no longer blocks FK inserts.
- Add `set lock_timeout` in the function's `SET` clause and map `55P03` to 503.

Do **not** weaken this to `FOR SHARE` or `FOR KEY SHARE`. The upsert's revision check relies on this lock for serialization. Two concurrent first-writes with `expected_revision=0` would otherwise both succeed, the second as an overwrite.

**B3 (conditional). The UI promises "deleted with the article" and "only visible to you."**
- If `saved_urls` ever uses soft delete or archive (`deleted_at`, status, legacy-fence tombstones), notes survive and GET still serves them. That makes the promise false. Add the same live-row predicate in the RPC, and purge notes when the article is soft-deleted.
- If `saved_urls.user_id` can change (import merge, account merge), the note row keeps the old `user_id`. It becomes orphaned: it doesn't leak, but it's retained invisibly. Fix: add `unique(id,user_id)` on `saved_urls` and make the note FK composite: `(saved_id,user_id) references saved_urls(id,user_id) on delete cascade on update cascade`.

## Should fix

- **Cleared notes still leave a record.** "Clear fields and save" keeps a row with `revision`, `event_id`, and `updated_at`. That row is needed for revision monotonicity, so keep it. Either reword the UI to "clears the content," or null the timestamps when all fields are empty.
- **Uncertain retry can misreport a conflict.** If the original save committed and then another tab wrote, the retry gets a 409 labeled "modified elsewhere," even though the user's own save succeeded first. This is acceptable, but the message could say "may include your earlier save."
- **Browser support.** `AbortSignal.any` throws synchronously on older Safari, and that looks like an uncertain save. Feature-detect it and fall back to a manual combined controller.

## Verify (not visible in the files provided)

1. `readerResponse` sets `Cache-Control: private, no-store` and `Vary: Cookie`. The GET returns private text.
2. The modified `ReadingPanel.jsx`, `BrainReadingToday.jsx`, `page.js`, and `http.js` never forward note or judgment into brain-reading, digest, or workspace payloads. `http.js` was shown whole, not as a diff, so I can't tell what changed.
3. Account data export and deletion flows: decide whether notes are included, and document the choice.

## Missing tests (minimum)

**DB:**
- `service_role` direct `select` on `article_personal_private.note` is denied.
- `anon` and `authenticated` cannot execute the RPC.
- Another user's `saved_id` returns `NOT_FOUND`.
- Two concurrent PUTs with the same `expected_revision` produce exactly one 409.
- Same `event_id` replay returns an identical result; replay with a different body returns `IDEMPOTENCY_CONFLICT`.
- An article delete that races a save cascades cleanly.
- A GET does not block an FK insert.

**JS:**
- NUL and lone-surrogate input returns 400.
- The client can recover from a persistent 503.
- Parity between the JS and SQL validators.

**Static:**
- No code path other than `article_personal_access` references the schema.
