# IMA automation: offline admission report

The first increment is an offline shadow planner, not an automatic importer.
It cannot write PA, Obsidian, score results, or a scheduler checkpoint. No network
or model is called. `production_ready` is always false, even when every row matches.
This keeps the osstack runtime recovery issue separate from product development.

## Run

Node 22 or later, no dependency installation required:

```sh
IMA_PLAN_PRINCIPAL=OWNER_UUID IMA_PLAN_PROJECT=https://PROJECT.example \
  node apps/web/scripts/ima-import-plan.mjs sources.json baseline.json new-report.json
node --test apps/web/scripts/test-ima-import-plan.mjs
```

The principal/project must explicitly match the supplied baseline. This is an
accidental cross-account guard, not authentication or proof of baseline origin.
Supply private snapshots from the intended account. A historical baseline is
useful for regression but cannot authorize a production import. No tokens belong
in these files. Keep private inputs and reports outside Git.

Sources are an array of `{source_id, body, body_sha256, url?}`. Hash the **exact
UTF-8 body**, without trimming, line-ending normalization, or version strings.
Optional `content_kind` is `original` (the existing export default) or `transcript`;
other kinds are unsupported. Optional `coverage` defaults to `unknown`;
`partial`/`selection` are held. Unknown coverage is **not** a full-content claim.
The operator remains responsible for mapping a real source type correctly.

Baseline shape:

```json
{
  "principal": "OWNER_UUID",
  "project": "https://PROJECT.example",
  "snapshot_at": "2026-09-21T00:00:00Z",
  "records": [{
    "id": "EXISTING_CONTENT_ITEM_ID",
    "source_ids": ["IMA_SOURCE_ID"],
    "url": "https://publisher.example/article",
    "body_sha256": "EXACT_CURRENT_REVISION_SHA256_OR_NULL",
    "removed": false
  }]
}
```

Use canonical current revisions, retaining tombstones in the baseline. Include
all applicable source aliases. For non-web records supply a null URL rather than
inventing an HTTP identity. The caller must verify revision hashes against the
actual stored bytes when exporting; the planner only receives those hashes.

## Decisions

| Action | Meaning |
| --- | --- |
| `create` | No source, normalized URL, or exact-body match in this snapshot |
| `reuse` | One existing identity with the same exact body |
| `duplicate_in_batch` | Same body as an earlier proposed create; preserve alias for future ingest |
| `needs_body` | Empty/whitespace body or explicitly incomplete coverage |
| `conflict` | Changed body, ambiguous identities, tombstone, invalid URL/hash, or inconsistent batch |
| `unsupported` | A content kind outside this increment |

Source ID and normalized URL take priority; body matching is only a fallback.
The report exposes `match_basis`. Equal bodies with two differing nonempty URLs
are held as `url_mismatch`, including within a batch (for example two access-denied
pages). When a URL is absent, body matching remains a proposal, not identity proof.
Every source row and batch row index is retained. This is not a command to delete duplicate notes.
All conflicting versions of a repeated source/URL are held, not just the later
row. Updated bodies require a later explicit revision workflow; no longest-body
or last-write-wins rule is applied.

Exit 0 means this snapshot has no held rows; exit 2 means body gaps/conflicts/
unsupported rows remain; exit 1 means input, binding, or report creation failed.
Unknown coverage is visible per row and in `unknown_coverage_count`. Invalid input
prints only allowlisted error codes; `OUTPUT_EXISTS` distinguishes a retained report.
Output creation is exclusive (`wx`, mode 0600), refusing existing files or final
symlinks. Use a private trusted output directory. Counts on stdout omit article
text, titles and source-path fields. Source IDs are opaque and reproduced literally:
if an exporter uses a URL/path as its ID, that string remains in the private report.
The report includes source/item IDs and hashes, so it is still private metadata.
A crash can leave an incomplete report; a report is never
a durable processing checkpoint and must be parsed before use.

## Remaining production gates

The existing `import-ima-note.mjs` uses the legacy HTTP entry point. Scheduling it
does not enable canonical ingest or repair a retired legacy consumer. Before
automatic writes, implement and verify owner-bound producer admission, stable
retry receipts, extraction completeness, scoring reconciliation, and materializer
cutover. PA Cloud remains the authority; capture clients do not choose Vault paths.
No existing deployment, flag, cron, or user article is changed by this increment.
