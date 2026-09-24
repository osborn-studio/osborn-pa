# CP2a verification — 2026-09-24

Base: `65cffab1f8afcb1b32da04351c7171cd4f3d300b`. This independent branch does not include draft PR55 / CP1b, so its full-suite count differs. No tests from PR55 were deleted. No production access or private samples.

- Initial regression suite on old code: 8 failed, 1 passed, plus an unhandled rejection from the old unbounded write path used by the synthetic abort harness. Missing/private-public credentials, transport failure and cleanup defects were reproduced.
- Final focused capture/route/client suites: **5 files / 65 tests passed**.
- Final full web suite under Node22: **232 files / 5029 tests passed**.
- Production build, `ci:governance` and shared domain/SDK/prompt-kit tests: **passed**.
- All47 frozen six-station schema/golden hashes match the committed compatibility manifest.
- Real loopback HTTP exercises header/body compatibility, non-followed307 redirects,503 rejection, absent private configuration, and whitespace misconfiguration. These tests run the real client against an ephemeral synthetic HTTP server; they do not exercise a production Vault/database or certify remote durability.
- Service integration uses fake repositories and synthetic classifier output, with assertions on canonical identity, saved/queued status, one enqueue per failed invocation, URL/text blocked metadata, queue failure propagation, write/health abort deadlines and zero remaining timers.

No exactly-once or atomic cloud-save/outbox guarantee is claimed. Lost ACK can yield both a remote write and a queue entry; the rollout gate requires reviewing permitted replay/consumer ownership before activation. See CP2A-PRIVATE-WRITER.md for remaining CP2 work. Claude audit evidence/disposition is recorded alongside this file in CP2A-AUDIT.md.
