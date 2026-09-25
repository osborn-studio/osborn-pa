# Action drafts local verification — 2026-09-25 UTC

Scope: owner-only reading → persistent next-step draft → explicit acceptance →
canonical reader link. All database/browser materials were synthetic and all
migrations ran against disposable local PostgreSQL. No production settings,
article queues, model credentials or cloud services were changed.

## Executed checks

- Web suite: 244 files, 5,196 tests passed.
- Next.js production build passed on Node 22.
- PostgreSQL: owner isolation, private table denial, create/replay/conflicting
  replay, concurrent CAS, explicit acceptance, reject unseen wording, immutable
  source binding, source revocation, deletion without source access, scrubbed
  tombstone, stale-create rejection, full clear, pg_dump recovery, runtime-only
  recovery reconfirmation, and migration rollback.
- Browser with real HTTP and PostgreSQL: four widths (320/768/1024/1440), create
  with lost response and retry, edit before accepting, canonical source link,
  reload persistence, clear retry, keyboard interaction and overflow checks.

## Audit disposition

Claude CLI `claude-opus-5-5` performed a tool-less independent review. Its first
review identified recovery of withdrawn acceptance, unavailable actions without
individual removal, and accepting changed wording. Fixes add generation-based
reconfirmation, content-scrubbing deletion with a CAS tombstone, and equality with
saved wording on acceptance. The review also prompted null/NUL input rejection,
clear-form cleanup, protected pending retry, and action-list loading before plan
calculation. The browser lost-response injector now matches writes only.

Exact source pins are deliberately retained: a newer article revision must not
silently stand in for the evidence behind an earlier action. Unavailable actions
show only an owner-scoped ID/revision and delete control. Policy pause applies to
action access in this release. Per-action deletion is an active-store operation;
only full personal-data clear has independent ledger protection across backup
restoration. These limitations are documented in ACTION-DRAFTS.md.

No synthetic check proves recommendation usefulness or real owner acceptance.
Production migration/deployment and W5 real reading remain separate acceptance
steps.

## Second review disposition

The second Opus 5.5 review found no P0 and raised two conditional P1 concerns.
The account-lock concern is already covered: `reading_access_v2` delegates to
`reading_access_v1`, whose state path selects the account `FOR UPDATE`; both
clear and restore take the same advisory/policy locks before capture/account
locks. The action wrapper holds these locks through the write transaction.
The migration-order concern was valid for the test harness and is fixed: learning
now migrates before action drafts, matching production timestamp order.

Remaining bounded behaviors: retries after a later edit/source revocation may
conflict; active-operation identity includes the deployed policy manifest;
tombstones persist until full clear; pause also gates draft access. These do not
automatically create, accept or dispatch another action. Runtime recovery returns
all nondeleted entries to reconfirmation because the backup may predate later
changes. The UI reloads actions after a conflict instead of implying an empty list.
