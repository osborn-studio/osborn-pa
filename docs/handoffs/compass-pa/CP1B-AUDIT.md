# CP1b independent audit and disposition

Claude CLI requested and reported `claude-opus-5-5`, tool-less review/challenge (`--disable-slash-commands --tools ''`, strict empty MCP config). Only repository code and synthetic test evidence were supplied. The reviewer did not execute tests. Codex ran the checks in [verification](CP1B-VERIFICATION.md).

## Round 1 disposition

See [raw review](CP1B-OPUS-ROUND1.md). Findings are reviewer hypotheses, not automatically accepted facts.

| Finding | Decision / evidence |
|---|---|
| Root checked before normalization but used after normalization | Accepted and fixed: lstat and write now use the same normalized root. Regression fails against former helper and passes after fix. No race-free or all-ancestor-symlink protection claimed. |
| Python may send section:null | Actual `main.py` conditionally adds section only when truthy; canonical knowledge-save sends only path/content/replace. Hypothesized regression is not present in these producers. Null/empty modes and provided invalid section intentionally fail per strict contract. Uninventoried callers remain a rollout blocker. Explicit negative tests added. |
| isWellFormed unsupported on Node18 | Repository engines require >=22, verification uses22, CI supports22/24. No Node18 support claim. Actual host version is now an explicit activation check. |
| Escaped JSON may reach body cap before content cap | Accepted documentation clarification and escaped-emoji/raw-body-boundary tests. Both caps independently apply. |
| Public health discloses availability | Deliberately retained generic boolean availability for existing unauthenticated health caller; no reason/path/token disclosure. Documented. POST still authenticates first; test now asserts bodyUsed=false. |
| Four-mode golden/mock uncertainty | Supplied full pre-existing read-safety suite to round2: all modes assert exact bytes; fs mock spreads real implementation including lstat. All focused tests pass. |
| node_modules appears untracked | Temporary dependency symlink was removed after Turbopack rejected it; installed from unchanged lockfile. Not staged. |
| Existing arbitrary privileged paths / owner-session CSRF | Added to explicit remaining debt. This route validation does not certify these older boundaries; no global auth or path-policy migration added. |

The operational gate remains separate: unknown active host/callers/request sizes prohibit merge/activation. This is a draft implementation, not a production release certificate.

## Round 2 disposition

See [raw review](CP1B-OPUS-ROUND2.md). Reviewer closed the first-round issues and gave conditional approval. Private-token absence was investigated against the actual privilegedAuth source: it never accepts public-token fallback. The proposed blanket requirement for a private token would incorrectly disable the supported owner-session-only path. Instead, readiness now requires at least one configured private-token or owner channel. A regression test first failed for no configured channel; after the fix, public bearer stays401, unconfigured health503, owner-only health/write200, other-user session401. Focused suite84 passed. Producer surrogate truncation is now an explicit rollout check; malformed strings remain rejected.

## Final targeted verification

[Round3](CP1B-OPUS-ROUND3.md) reviewed the actual authentication helper, updated config gate and synthetic tests, and reported no blocking finding in the auth-readiness change. It did not run tests or approve production activation. Minor follow-ups retained: whitespace normalization differs between readiness and existing auth comparison, and the session mock does not prove the real authentication provider's behavior. Operator config should have no surrounding whitespace; health is not a login probe. No authentication refactor was added to this slice. Final local full suite:231 files/5055 passed; build and real HTTP smoke pass.
