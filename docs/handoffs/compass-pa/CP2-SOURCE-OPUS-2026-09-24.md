# CP2 source review — Claude CLI Opus 5.5

Source-only review; no private records, backup contents or credentials supplied.

# CP2a / CP2b audit: static review of the pasted material only

This is based only on what you pasted. I did not see `legacy-vault-client.js`, the Vercel Telegram webhook handler, `privilegedAuth`, the Bot's send and reply helpers, or `VAULT_WRITE_NOTICE`. Findings that depend on those files are marked **conditional**.

## Source versus deployment

The two deployment facts you gave decide what CP2b can actually do:

- **CP2b changes Python source that the live Bot does not run.** Vercel handles the Bot. Retiring `obsidian_write` and the sync entrypoints in Python has no effect on production. The CP2b doc correctly avoids claiming otherwise.
- **The retained GCP reminder is the one live path to old Python.** Disabling anonymous webhook access stops Telegram from reaching the old GCP webhook. It does not stop scheduler-invoked, authenticated runs of the old revision. If that reminder's deployed revision predates CP2b and calls `cmd_summary`, it still calls the old `obsidian_sync_summary`. That function writes a daily note if the writer is reachable and accepts its credential.
- **The deployed write fence is on the writer side, not in CP2b.** In `writer-config.js`, the writer root is null when `VERCEL` is set, and also unless `OBSIDIAN_WRITER_HOST=local-persistent` and a real, non-symlinked directory exists. Any old client can still write if both of these are true:
  - a local-persistent writer is running;
  - the client holds `INTEGRATION_TOKEN` or an owner session. `privilegedAuth` accepts either.

## Concrete source bugs

1. **Filename collision can corrupt or merge notes through the direct writer** (`knowledge-save.js`, text and URL paths). The path is `${folder}/${sanitizeFilename(title)}-${YYYYMMDD}.md`.
   - The text path has no dedupe, so two different notes with the same generated title on the same day get the same `obsidianPath`.
   - `tryDirectVaultWrite(obsidianPath, markdown)` passes no mode. The legacy writer's default is `append`, judging by the old Bot signature. If so, the second note is appended into the first file, producing two frontmatter blocks and two `id`s in one file. In replace mode, the first note is silently lost.
   - An empty or fully stripped title gives `-YYYYMMDD.md`, which collides across all such notes that day.
   - This is the in-place write hazard CP2 exists to retire, and it sits in the path CP2a hardened.

2. **Overwrite creates a second vault note with the same `id`.**
   - The overwrite strategy calls `replaceOwned` on the same row but recomputes `obsidianPath` from the new title and today's date.
   - The frontmatter `id` is unchanged, the new file goes to a new path, and the old file is orphaned.
   - Local state ends up with two notes carrying one canonical row id.

3. **`deps.__overwriteExistingId` mutates a caller-owned object** (latent). `saveKnowledge` writes the id into `deps` and never clears it, including when extraction or classification later throws.
   - If a caller ever reuses a `deps` object, for example one built at module scope in the route or in a batch import loop, a later URL save for an unrelated URL will `replaceOwned` the earlier row.
   - The default `deps = {}` hides this in tests. It should be a local variable.

4. **Date skew between the filename and your local day** (low). Filename and `saved` both use UTC `toISOString()`. For a GMT+8 owner, captures between 00:00 and 08:00 local time get the previous day's date. This also widens the collision window in item 1.

5. **`folder` in the path comes unvalidated from the LLM** (conditional). It comes from `classify` and goes into the writer path without checks. It is only safe if the server-side lexical traversal fix covers `obsidian-write`. Verify that the fix is in this tree's route.

6. **Bot `cmd_summary` has fragile cloud and render handling.**
   - The result of `hm_life_command("review", …)` is ignored, so a failed cloud review still produces a "summary" reply with no warning. The doc calls this "retain the review call", but failure is invisible.
   - `g["done"]` and `ev['title']` raise `KeyError` on malformed items, while nearby code uses `.get`. The whole scheduled summary is then dropped.
   - `ds` comes from `nb`, while `periodStart` comes from a separate `today_str()` call. At midnight, or if `today_str` uses a different timezone, they can disagree.

7. **The `/journal` echo can fail to deliver** (conditional on the send helper). The echo is now the only "manual save" artifact.
   - If replies use Telegram Markdown parse mode, unbalanced `*`, `_` or `[` in the user's text causes a 400.
   - Text near 4096 characters plus the notice exceeds Telegram's limit.
   - In either case the manual-save instruction never arrives. The user's own message still exists in the chat, which limits the damage, but the regression is untested.

## Test gaps (`knowledge-save-private-writer.test.js`)

- **Health-call credentials are never checked.** Only `calls[1]` (the POST) is asserted to carry `Bearer synthetic-private` and `redirect: "error"`. The health call (`calls[0]`) could send `INBOX_TOKEN` or follow redirects and every test would still pass. This matters because the doc claims it "never falls back to INBOX_TOKEN".
- **Whitespace handling is only half tested.** Only `""` and `"   "` are covered. There is no test for a padded token such as `" tok"` or `"tok\n"`, although the doc says the client requires a "whitespace-clean" token. There is also no collision test with a padded public token.
  - The server side (`writer-config.js`) trims and accepts padded tokens. So client and server treat whitespace differently, and nothing pins that difference.
- **Nothing covers the collision bugs above.** No test saves two same-title notes on the same day, and none checks the overwrite path's `obsidianPath`.
- **Body cancellation is claimed but not asserted.** The mocked responses have no `body`, so the doc's "response bodies are cancelled" is not verified here.

## Documentation inaccuracies

- **CP2a status line may be stale.** It says it is "independent of the draft CP1b host-gating PR55". But `writer-config.js`, with the `OBSIDIAN_WRITER_HOST` and `VERCEL` gates and its reference to CP1B-ROLLOUT.md, is in this tree. Either the status line is stale or this tree mixes the two slices. State which.
- **CP2b test evidence is oddly scoped.** It reports "30 Bot tests … (all tests in test_knowledge.py)", yet those tests cover summary, journal, webhook and scheduler delivery. Either the file name or the scope statement is wrong.
- **CP2a's "no raw failure detail logged" holds only for the client.** `knowledge-save.js` itself logs `err.message` for lifecycle failures and grain enrichment failures. Clarify the scope of the claim.

## Operational gaps

**Already documented:**
- No exactly-once delivery, so a lost ACK leads to a queued replay.
- Enqueue is not atomic with canonical persistence.
- A 2xx ACK is trusted.
- There is no route `maxDuration`; the HTTP stages alone can take 13 s.
- HTTPS for non-loopback targets is not enforced.
- The inventory and fencing of old workers, sync scripts and offline clients is not done.
- CP2b is a source fence, not an OS or process fence.
- Product acceptance of `/journal` no longer persisting is still needed.

**Not documented, and should be added:**
1. **The retained GCP reminder needs an identity check.** Record the deployed revision and entrypoint, and whether it can reach `obsidian_sync_summary` or `obsidian_write`. Record which credential it holds and whether the writer would accept it.
2. **The Vercel webhook needs an equivalent audit.** CP2b explicitly makes no claim about the JS handler. Check whether it has its own `/journal`, summary or decision-log path into `obsidian-write` or `tryDirectVaultWrite`. That is the path users actually hit.
3. **Confirm the Telegram webhook target.** `getWebhookInfo` should show the Vercel URL, and no polling process should remain on GCP.
4. **`INTEGRATION_TOKEN` is now the writer's sole bearer, but rotation is not authorized.** Any old deployment holding it can still write to a live local-persistent writer. Record that residual risk until rotation is approved.
5. **Vercel saves will usually end up queued.** On Vercel, if `knowledge-save` targets a writer whose `configuredWriterRoot` is null, every save is `queued` after spending a health round trip. Record which endpoint production actually targets, so "queued" is understood as normal and not an incident.

## Adjacent issue, out of scope

With `PA_BRIDGE_ENABLED=on`, all duplicate responses return `canonical_id: null`, because they have no `canonicalRecord`. That could break clients that key on `canonical_id` for duplicates.

## Suggested fix order

1. Items 1–3 above.
2. The health-call assertion and whitespace tests.
3. Documentation of the GCP reminder and Vercel handler, before calling CP2b "retired" in any deployed sense.

## Verified disposition

- Same-title path collision, overwrite path drift and mutable dependency overwrite target reproduced with failing behavioral tests. Fixed in the capture safety follow-up; Cloud assigns a unique bounded filename for new captures and retains an existing valid path on overwrite. Existing notes are not renamed or migrated.
- Unsafe classifier paths fall back to inbox before canonical/queue persistence. Unsafe existing paths fail before any write. Server filesystem guards remain separately required.
- The health probe intentionally sends no credential (the endpoint is public). Tests now assert that, redirect denial, padded private-token rejection and response-body cancellation.
- GCP reminder source was separately inspected locally: daily_reminder can reach the old writer functions and targets osbornpa.com. Source retirement is not deployed retirement. Vercel writer host denial is the containment boundary; scheduler reminders remain enabled. No actual private data was sent to the reviewer.
- UTC date naming remains explicit legacy behavior. This patch does not claim user-local day semantics, atomic cloud/queue persistence, protection from independently running old writers, or exactly-once HTTP writing.
- Python summary/journal delivery edge cases and the adjacent duplicate canonical identity observation require separate verification; the supplied excerpts did not establish them as new regressions.
