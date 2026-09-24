# CP1b verification — 2026-09-24

Base: `824b236f204dadf385f3b107fbb1d134835532df`. All notes and credentials in tests are synthetic. No production deploy, private Vault access, database migration or shared-project modification.

## Executed checks

- Initial new validation suite: **21 failed / 12 passed** before implementation; unknown modes, missing host gating, token collisions and caps reproduced. An initial unbounded stream fixture was corrected to a finite 34-chunk stream before this recorded RED run.
- First focused route/path/auth set: **72 passed**. Five more cases added afterwards cover owner-session gating, symlink root/leaf and traversal, UTF-8 chunk boundaries, and redacted stream failures.
- Final Node 22 full web suite: **229 files / 5046 tests passed**. See the earlier CP1a verification for the original read-failure test evidence. These tests run real temporary files; they do not prove safe concurrent human editing or physical partial-write recovery.
- After round-1 audit: **82 focused tests passed**. Root normalization regression fails on the previous helper, passes after the fix; added raw-body exact-boundary and escaped-emoji tests, null/empty strict-input assertions, and bodyUsed=false auth assertion.
- Node 22 `npm run build --workspace human-calendar`: **exit 0** with dependencies installed locally using the existing lockfile. Initial cross-worktree node_modules symlink was rejected by Turbopack; removed and replaced with a normal install. No build settings or lockfile changes.
- `npm run ci:governance`: **exit 0**.
- All **47** `COMPATIBILITY.json` frozen schema/golden hashes match. This is source-contract preservation, not fresh Brain/Alpha deployed-consumer acceptance.

## Real local HTTP smoke

The production build was started twice on loopback-only ephemeral ports under Node 22, using a temporary synthetic Vault and synthetic tokens. Without the local-host attestation: health **503**, write **503**, original bytes preserved. With the attestation: health **200**, replace **200** with exact expected disk bytes, unknown mode **400** with bytes unchanged. Both processes were stopped and the temporary Vault removed. This tests packaged runtime behavior, not production hosting or physical durability.

## Scope of acceptance

The successful output of all four modes is covered by the existing real-filesystem suite; the new tests exercise input/host/credential rejection and boundary content size. Request byte caps count the stream rather than trusting Content-Length. Legacy callers were inspected in source; deployment caller enumeration and actual payload distributions remain unknown.

Production activation is blocked by [CP1B-ROLLOUT.md](CP1B-ROLLOUT.md), independently of green code tests. The configuration value is an operator attestation, not an automatic durability certification. No root credential values or private notes are needed to review this PR.
