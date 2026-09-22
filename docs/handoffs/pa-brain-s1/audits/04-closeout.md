# Claude CLI Opus 5 — closeout

## Verdict

**P1-1 (scope move): resolved.** `authorize()` gates on `same(scope, rights.owner_scope) && same(scope, grant.scope)` before anything else, and `redistribution !== 'allowed'` fails for every purpose, not just external. So a stale grant cannot follow an item into a new workspace, and a `denied` policy cannot export locally either. The test covers both arms. Your reasoning about the trigger is sound: narrowing it to ANY grant row would deadlock moves permanently given retained audit rows, and the post-move state is fail-closed regardless of the trigger.

**P1-2 (alias snapshot): resolved.** The alias-pointer lookup runs before the latest-version lookup, so an unchanged alias returns its own immutable version and `pa_source_version` does not grow. The `p_raw is distinct from saved_urls.content` guard prevents one alias from snapshotting another's text, so the alternating-insert path is unreachable. `ownedSource` reads `s.data.content` and `link.data.version_id` from the same alias, so the freshness check stays self-consistent. Re-pointing to an existing version on hash equality is correct dedup, not the cross-history dedup you disclaimed.

**P1-3 (dead errors): partially resolved — one concrete gap below.**

## Unresolved

**1. Dependent cleanup misses exhaustion-dead entries (`outbox.js:discard`).** The dependent sweep is gated on `row.retryable === false`. A reliable knowledge event that dies from 3× transient failure (503, offline) is marked dead with `retryable: true` — `markStatus` sets `retryable: !terminal`. Discarding that entry deletes only its own `seq`. The later pending events for the same `ref_id` survive with `expected_revision` values that now skip the discarded event, and `sync_state` still holds the pre-failure revision, so every one of them replays into a 409 and dies individually. Reachable path: two queued actions on one item → 3× 503 → entry 1 dead/retryable → user clicks 丢弃 → entry 2 permanently conflicts.

Two sub-issues compound it: the SyncStatus discard button only shows the "移除依赖操作" wording when `retryable === false`, so for this case the user is told nothing; and `blockedKnowledge` is seeded from all dead rows regardless of `retryable`, so the queue for that `ref_id` is stalled until each stale entry is cleared one at a time.

Not data loss and fail-closed, but it contradicts the stated invariant ("discard removes dependent pending operations for that item"). Fix is one predicate: gate the dependent sweep on `row.entity === 'knowledge' && row.dedupe_key?.startsWith('knowledge:event:') && row.status === 'dead'` rather than on `retryable === false`, and label the button from the same condition.

## Notes, not blockers

**`verifySourcePack` option spread.** `authorize({ ...options.trustedConfig, ...options, source: v })` places caller options *after* trustedConfig, so a caller passing `rights`/`grant`/`scope` at the top level overrides the trusted config. The `same(record.rights, trustedConfig.rights)` check above does not cover this, since it compares the record to trustedConfig, not to what authorize actually receives. All current call sites are safe; pinning the fields explicitly (`{ rights: tc.rights, grant: tc.grant, scope, purpose, recipient, now, source: v }`) removes the footgun.

**Post-move error text.** After a workspace move, retained `pa_source_version` rows carry the old `workspace_id`, so `ownedSource` throws bare `scope_denied` at the `v.data.workspace_id !== c.data.workspace_id` check with no repair hint, even though re-snapshot fixes it. Cosmetic for S1; the other `source_unavailable` failures all carry recovery text.
