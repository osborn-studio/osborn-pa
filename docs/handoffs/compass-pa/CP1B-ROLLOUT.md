# CP1b: bounded, explicitly configured legacy Vault writer

Status: implementation and synthetic verification only; **draft / not approved for production activation**. Initial base: main `824b236`; final integration includes main `65cffab` / PR54 W4a. No production settings, private notes, process lists or credentials were inspected. No CP2 migration is performed here.

## Changed contract

Authentication remains private INTEGRATION_TOKEN or owner session, and runs first. All four legitimate modes retain their existing output bytes. Omitted mode remains append; unknown/null modes fail with 400. Invalid JSON, invalid UTF-8/unpaired surrogates, non-object payloads, invalid string fields or non-heading sections fail with fixed codes before file mutation. Unknown extra properties are ignored for compatibility. Explicit null/empty mode and a provided null/invalid section now fail rather than falling through/being ignored; the inspected producers do not send these forms, but unenumerated callers must be checked.

Provisional caps: body 2 MiB (count actual stream bytes, including absent/false Content-Length); decoded content 1 MiB; path 4096 UTF-8 bytes; section 1024 UTF-8 bytes. Over-limit returns 413. Section, when provided, must be a single Markdown ATX heading with 1–6 hashes and a nonblank title. Both caps apply independently: JSON escaping (including Python ensure_ascii and emoji surrogate pairs) can hit the raw-body cap before decoded content reaches 1 MiB. These limits are NOT established from production traffic. A smaller platform cap wins. S1 pack limits are unchanged.

The writer requires `OBSIDIAN_WRITER_HOST=local-persistent` and an absolute, existing, non-symlink `OBSIDIAN_VAULT_PATH` other than the filesystem root. Vercel always returns 503, even if these settings are present. There is no HOME fallback or automatic root creation. Equal private and public tokens (INBOX_TOKEN or NEXT_PUBLIC_INBOX_TOKEN) disable this writer, including owner-session writes. At least one authentication channel must be configured: private token or OWNER_USER_ID. Owner-session-only operation is supported; public bearer never substitutes for a missing private token. Health does not promise bearer authentication is available on a session-only host. This check is intentionally route-local; unrelated privileged routes are not changed.

`GET /api/obsidian-write/health` is uncached and returns 503 with the same generic unavailable code when the host configuration/root checks fail. A 200 proves only configuration and directory availability, NOT write permission, persistence across host replacement, physical durability or concurrency safety. An operator must verify those separately. The unauthenticated health probe intentionally exposes only this boolean availability, as required by the existing tokenless knowledge-save probe. It does not identify which check failed. POST authenticates before reading the body or exposing its own readiness response. No root/path/token is returned. Directory checks can race with later filesystem operations; this is not a filesystem sandbox.

## Caller inventory (source evidence, not live status)

| Caller | Source | Current request | Compatibility / open evidence |
|---|---|---|---|
| Canonical ingest | `apps/web/app/api/lib/services/knowledge-save.js` | health GET; POST replace with string path/content; private token falling back to public token | Payload shape compatible; actual size/host unknown. Public fallback remains CP2 debt; private token must be configured. Health 503 enters existing offline path; save semantics unchanged. |
| Telegram summaries | `apps/bot-telegram/main.py` | section, `## Auto-generated Summary` | Shape compatible; actual size/host/private credential unknown; current caller does not consistently surface returned false to user. CP2 must stop human-diary mutation with a visible outcome. |
| Telegram journal | same | section, `## Evening Reflection` | Same restrictions; no claim this makes section replacement safe against human edits. |
| Telegram decision memory | same | append-to-section, `## Recent Updates` | Shape compatible; actual host/size unknown. |
| Other direct/owner/manual callers | not established | unknown | Must inventory before activation; do not infer absence from repository search. |
| Legacy sync/backfill/watchers and new materializer | `BASELINE.md` | direct filesystem, bypass HTTP | Not protected by this route; actual activation/OS identities/permissions unknown. |

## Release gate — unresolved

1. Name the real local writer host, persistent volume, OS user, service operator and all active writers. No Vercel filesystem is a supported destination. Use Node 22 or 24 (repository minimum is Node 22; isWellFormed needs Node >=20). Enter the physical directory path; the code normalizes it before checking and using it, but parent symlinks are not a durability certification. Verify the configured root is not a cloud-synced/network/shared-human-edit root; never just set the attestation on an unverified machine.
2. Check raw serialized request bytes and decoded field-size distributions without collecting note contents. Check producer substring/slice truncation for unpaired UTF-16 surrogates (server rejection is intentional; never silently write replacement characters). Confirm field limits against each deployed producer and use isolated synthetic edge cases. Unknown callers or sizes block strict-behavior rollout.
3. Verify private/public separation without publishing credential values. Inventory all holders before any credential rotation; do not globally rotate shared service_role credentials as part of this patch.
4. On an isolated local host, configure a dedicated synthetic directory and verify four modes, rejection cases, unavailable health, producer offline/queue behavior, restart persistence and independent OS permission boundaries. For live hosts, separately complete CP2 ownership/fencing; this patch does not make a shared Vault safe.
5. Before merge or deployment, establish environment authorization and operator acknowledgement of the intentional 503 change. Keep this PR draft while these facts remain unknown. Do not silently enable old human-diary writers to make a dashboard green.
6. Rollback by disabling the local writer attestation and maintaining the canonical capture/queue path. Do not recover service by reintroducing HOME fallback, equal public/private tokens, or arbitrary writing. Reverting this commit reopens those behaviors and is not the default rollback.

## Remaining debt

No atomic/durable write protocol, concurrent-editor protection, symlink-race immunity, lossless handling of existing invalid UTF-8, per-caller OS isolation, or bounded existing-file/output size is claimed. `writeFile` can truncate a file before a physical write fails. This slice bounds incoming request memory, not the entire writer's memory or disk growth. HTTP slow-body deadlines are supplied by the hosting server; no new timeout is introduced here. CP2 owns producer migration and safe exclusive materialization, not this PR.

Additional pre-existing debt: privileged paths are not restricted to Markdown and can target plugin/config files, so credential holders are highly privileged. Owner-session CSRF behavior requires its own review of cookie/origin policy. Neither risk is certified resolved by these input checks.
