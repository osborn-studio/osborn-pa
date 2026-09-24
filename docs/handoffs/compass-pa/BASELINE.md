# Compass CP0 baseline and CP1a scope

Source baseline: `66e8e0fe84eafcf9e7e6fa1834b2f714a357a1e7` (latest main fetched for this slice). Work branch: `codex/compass-vault-read-safety`. The original user workspace and its AGENTS/research/untracked plan files are untouched.

The approved task plan is the conversation's “Compass → PA 产品工程实施规范 v1.1”. This slice implements only CP1a: stop on non-ENOENT read failures and redact raw filesystem failures. CP1b/CP2 rollout remains gated on runtime writer inventory. No new modes, capabilities, migrations, flags or production activation.

## Source inventory (not proof of deployed processes)

| Writer | Evidence | Current runtime status |
|---|---|---|
| knowledge-save HTTP replace | apps/web/app/api/lib/services/knowledge-save.js | Unknown actual OBSIDIAN_WRITE_URL/host; values not read |
| Telegram section/append-to-section | apps/bot-telegram/main.py | Unknown deployed bot/version |
| Legacy queue and cron | apps/web/scripts/sync-queue.mjs; knowledge-sync-cron.sh | Unknown running jobs/queued work |
| Local canonical no-overwrite consumer | apps/web/scripts/knowledge-materialize.py | Unknown activation/root; dedicated empty root remains required |
| Backfill and vault watcher | apps/web/scripts/knowledge-vault-backfill.mjs; vault-watcher.mjs | Unknown activation/interaction |
| Human editor, cloud sync, other/offline devices | Requires operator inventory | Unknown; no cooperative-lock guarantee |

No production Vault, secrets, process configuration or database was inspected. GitHub deployments API returned an empty list; this does not prove there are no Vercel deployments. Actual writer host, OS identity, private credential holders, sync clients, ownership fences and safe rollback target remain release gates. CP0 source baseline is complete; operational CP0 is **not complete**.

## New main changes relative to the plan

PR #51 is now merged: PA Brain reading W2/W3 code exists. See `docs/handoffs/brain-reading-loop/README.md`: independent deletion ledger remains a deployment prerequisite, not a deployed service. Do not reuse its recommendation epoch/feedback domain for LH work. This change does not edit the reading-loop package, schema, routes or flags.

`COMPATIBILITY.json` pins 47 existing S1/S3 schema/golden files to baseline Git bytes. Byte preservation is checked locally, not a claim that Brain/Alpha consumer smoke or production interop has run. PA source identity/outbox, Reader five labels and Alpha candidate protocols are unchanged.

## Remaining work

- CP1b: caller/host inventory before strict mode/size or host-gate rollout.
- CP2: credential and filesystem ownership proof before retiring deployed writers or enabling any new target.
- CP3/CP4: separate feature PRs, actual latest-main integration and lifecycle contracts; not implemented by this patch.
- CP5/CP6: cross-consumer evidence and production release gates remain separate.
