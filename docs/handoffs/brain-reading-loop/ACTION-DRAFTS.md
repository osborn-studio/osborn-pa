# Reading → explicit action drafts

Owner-only `/knowledge/today` now lets the reader write a next step for a selected
article, save it as a draft, edit it, explicitly accept/dismiss it, reopen it, or delete it. Each
entry links back to the authorized canonical source in the PA reader. Acceptance
is an expression of intent, not completion, a trading instruction, or dispatch to
Alpha/another system. No AI-generated acceptance or inferred preference is added.

## Contract and storage

`POST /api/brain-reading` uses `{action:"actions", input:{...}}`. Inputs include
`operation` (`list`, `save`, or `delete`), `epoch`, and `runtime_generation`. Save additionally
requires `action_id`, `request_id`, `expected_revision`, `plan_id`, `canonical_id`,
`text` (1–2000 characters), and `status` (`draft`, `accepted`, `dismissed`). Delete requires `action_id`, `request_id`, and `expected_revision`, and works
even when the source is unavailable. It scrubs text, pins and saved requests,
retaining a minimal CAS tombstone to prevent stale requests recreating the entry.
Creation
requires revision 0 and draft status. Subsequent writes use per-action CAS. Retry
the exact request after an uncertain response. A replay is accepted only while it
is the latest operation on that action; an older replay conflicts after another
write. The source identity cannot change. Accepted wording must return to draft
before editing; dismissed actions must reopen before acceptance.

Up to 100 live entries per owner/epoch are stored in the private database schema.
Session-only owner authentication, origin checks, the reading enablement gate,
the independent deletion ledger, runtime fence and policy pause all apply.
Creation resolves the source pin from a selected member of a live plan. Later
reads/writes reauthorize the stored pin independently of the recent-100 window
and plan expiration. Removed/archived/changed sources hide the entire action text
and reject edits; only an unavailable entry ID/revision and deletion control are
returned. No stored title or body is returned. Deleted entries free live capacity. Pausing recommendations
also pauses access to drafts in this version.

A runtime-generation change resets nondeleted actions to drafts with a
reconfirmation notice and increments their revisions: a backup cannot silently
reinstate withdrawn acceptance. Acceptance must use the already-saved wording.

An account epoch-change trigger deletes action rows during clear and restore
reconciliation. Backups remain subject to the existing retention policy; the
external ledger must be checked before serving restored state. Individual
deletions remove active records but, like individual question removal, are not
independently ledger-protected. Use full personal-data clear for erasure that
survives backup recovery. Reopening resets
the current acceptance timestamp. This is current state, not an immutable audit
history or proof that the user executed the action.

## Release and verification

Apply `20260925120000_brain_reading_actions.sql` after the reading/policy migrations
before deploying the new UI. No feature enablement is performed by migration.
The corresponding rollback removes draft data; deploy the old UI before rolling
back. Never run the rollback just to disable the feature.

- Unit/HTTP: `brain-reading-actions.test.js`, plus existing reading tests.
- Real database: `node apps/web/scripts/test-brain-reading-db.mjs` against the
  guarded disposable PostgreSQL on `127.0.0.1:55439`.
- Browser + real HTTP/database: add `BRAIN_READING_BROWSER=on` to that command.
  Tests save with a lost response, retry, accept, reload, follow the canonical
  link contract, and clear at four viewport widths.

Synthetic QA verifies mechanics only. W5 still requires real reading across three
days and an owner-accepted, source-linked action. Production deployment and that
real-use evidence must be recorded separately.
