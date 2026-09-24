# CP1a verification

Reference main: `66e8e0fe84eafcf9e7e6fa1834b2f714a357a1e7`. Runtime: Node v22.22.1. Dependencies installed from the unchanged lock with `npm ci --ignore-scripts`.

| Command/check | Result |
|---|---|
| New route tests against original source | 14 failed / 6 passed (expected RED) |
| `npm test --workspace human-calendar -- __tests__/obsidian-write-read-safety.test.js __tests__/obsidian-write-path-security.test.js __tests__/integration-auth.test.js` | 39 passed after audit corrections |
| `npm test --workspace human-calendar` | 228 files, 5003 passed, final Node22 run |
| `npm run build --workspace human-calendar` | exit 0 on Node22; no environment files copied |
| `npm run ci:governance` | passed on Node22 |
| `git diff --check` | passed |
| Frozen S1/S3 file SHA256 comparison | all 47 unchanged |

The initial accidental Node26 run failed 13 navigation tests on localStorage initialization; no navigation code was changed. The first Node22 full run had one unrelated review-goal UI assertion failure while the build was running. The goal suite then passed 30/30 alone; two subsequent full Node22 runs passed (5002 before the final test addition, then 5003). This is retained as a transient test observation, not hidden or claimed fixed by the Vault patch.

Only the filesystem boundary is tested here; auth is stubbed in the new route suite and separately covered by existing integration-auth tests. No production host, credentials, database, private notes, Brain network transport or Alpha consumer was exercised. Frozen byte preservation is not a substitute for later runtime compatibility acceptance.

Claude reviews are tool-less and use supplied engineering evidence; they do not independently execute tests. GitHub CI is a separate pending result when the PR is created.
