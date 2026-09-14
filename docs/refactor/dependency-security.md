# R39 dependency security fixes

Recorded 2026-09-13 PDT / 2026-09-14 UTC; refreshed after verifier feedback. **Patched dependencies are installed and the production build passes; deployment verification remains incomplete.** Live npm access fails with `ENOTFOUND`, and one existing test requires vulnerable Next 16.2.11. That assertion is outside the four allowed paths. No check was disabled and no deployment was performed.

## Versions and registry evidence

The official [Next AVIF advisory](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4) affects Next 16 before 16.3.3. Both [16.3.4](https://github.com/vercel/next.js/releases/tag/v16.3.4) and [16.3.5](https://github.com/vercel/next.js/releases/tag/v16.3.5) are published releases. Next 16.3.4 restores AVIF optimization with an updated dependency; [sharp 0.35.4](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) fixes the affected libheif dependency.

Live `npm view next@16.3.5 version engines dependencies optionalDependencies peerDependencies --json --fetch-retries=0 --cache=/tmp/r39-npm-cache` exited 1 with `ENOTFOUND registry.npmjs.org`. Web access confirmed the GitHub releases/advisories, but could not open registry URLs. Versions, engines, dependencies, dist URLs and integrity values were inspected in the existing public npm registry cache. Relevant target metadata was cached around 2026-09-14 06:32 UTC; this is cached registry evidence, not a successful live registry check.

The first npm lock generation with Next 16.3.5 failed with `ETARGET: No matching version found for @next/env@16.3.5` in offline mode. The cached Next metadata knows 16.3.5, but its env/SWC companion metadata ends at 16.3.4. This does **not** mean 16.3.5 is unpublished. The final pin is **16.3.4**, a published patched release with a complete cached companion graph. No lockfile version, hash or package metadata was invented. A later 16.3.5 update requires online npm resolution and repeat validation.

| Package | Before | Selected version / registry endpoint | Change |
| --- | --- | --- | --- |
| next | 16.2.11 | [16.3.4](https://registry.npmjs.org/next/16.3.4) | Web direct pin |
| @xmldom/xmldom | 0.8.13 | [0.8.15](https://registry.npmjs.org/@xmldom/xmldom/0.8.15) | Existing root override |
| dompurify | 3.4.12 | [3.4.15](https://registry.npmjs.org/dompurify/3.4.15) | Existing root override |
| js-yaml | 3.15.0 | [3.15.2](https://registry.npmjs.org/js-yaml/3.15.2) | Existing root override |
| postcss | 8.5.20 | [8.5.28](https://registry.npmjs.org/postcss/8.5.28) | Existing root override; web direct pin aligned |
| sharp | 0.35.3 | [0.35.4](https://registry.npmjs.org/sharp/0.35.4) | Existing root override |
| undici | 7.28.0 | [7.29.1](https://registry.npmjs.org/undici/7.29.1) | Existing root override |
| baseline-browser-mapping | 2.10.43 | [2.11.23](https://registry.npmjs.org/baseline-browser-mapping/2.11.23) | Lockfile only; existing transitive range |
| fast-uri | 3.1.5 | [3.1.7](https://registry.npmjs.org/fast-uri/3.1.7) | Lockfile only; existing transitive range |
| hono | 4.12.33 | [4.13.7](https://registry.npmjs.org/hono/4.13.7) | Lockfile only; existing transitive range |
| nanoid | 3.3.16 | [3.3.19](https://registry.npmjs.org/nanoid/3.3.19) | Lockfile only; existing transitive range |
| qs | 6.15.3 | [6.16.0](https://registry.npmjs.org/qs/6.16.0) | Lockfile only; existing transitive range |

These retain the existing API lines: patch updates, with compatible minor updates for Next, undici, baseline-browser-mapping, Hono and qs. No major upgrade or new override was introduced. The existing overrides for @swc/helpers 0.5.23, axios 1.18.1, follow-redirects 1.16.0 and form-data 4.0.6 remain intact. React/react-dom 19.2.7, next-intl 4.13.2 and all other direct APIs remain unchanged. PostCSS remains both a web devDependency and a production transitive dependency. Nothing was reclassified to hide an audit finding.

Next's env and all eight SWC packages resolve to 16.3.4. Sharp's native packages resolve to 0.35.4, with libvips packages at 1.3.3. npm also refreshed @emnapi/runtime 1.11.2 → 1.11.3 in that native dependency graph. The selected packages' declared engines accept Node 22/24; those runtime gates were not executed here.

## Source/API and reachability review

- `apps/web/app/api/lib/knowledge/docparse.js` and `apps/web/scripts/import-document.mjs` use Mammoth's `extractRawText({ buffer })`. Mammoth requires xmldom ^0.8.6, so 0.8.15 preserves that line and addresses XML parser exhaustion risks on document input.
- `apps/web/scripts/vault-watcher.mjs` uses gray-matter. Its installed YAML engine binds `safeLoad` and `safeDump`, so js-yaml stays on the patched 3.x legacy line (3.15.2); overriding it with 4.x/5.x would change those APIs.
- `apps/web/components/GanttView.jsx` imports jsPDF and uses `addImage` for canvas export. DOMPurify remains jsPDF's optional dependency. No direct DOMPurify hooks or HTML export call were found in this path.
- `apps/web/app/api/lib/knowledge/extract.js` constructs `new JSDOM(html, { url })`; jsdom depends on undici ^7.25.0. The override remains on 7.x. Exact exploitability of cache/interceptor/cookie advisories was not proven absent.
- Next supplies sharp and the image optimizer. No direct `next/image` import was found in the inspected web source, but `apps/web/proxy.js` excludes `_next/image` from its matcher. Absence of a component import is not proof that the optimizer endpoint cannot be reached.
- baseline-browser-mapping is used by Next and Browserslist; nanoid by PostCSS; fast-uri by Ajv; Hono by the MCP SDK; qs by Express/body-parser. Updates fit the existing transitive ranges. Installed HTTP/helper code is not proof of an exposed endpoint, nor was it removed to suppress findings.

## Advisory inventory

Exact URLs and affected ranges below come from npm advisory cache records matching the original locked production packages. The Next AVIF and sharp advisories were also opened on GitHub. Comparing the final lockfile with **all available cached advisory ranges** found zero production matches. This is not a replacement for `npm audit --omit=dev` and cannot establish that the registry has no additional findings.

| Package | Severity | Affected range in cache | Advisory |
| --- | --- | --- | --- |
| next | critical | `>=16.0.0 <16.3.3` | [GHSA-2xp9-vwfh-vxw4](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4) |
| next | critical | `>=16.0.0 <16.3.3` | [GHSA-p293-qw3h-jr36](https://github.com/advisories/GHSA-p293-qw3h-jr36) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-27p8-2357-5qqv](https://github.com/advisories/GHSA-27p8-2357-5qqv) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.13` | [GHSA-4w3w-2rp5-g8jm](https://github.com/advisories/GHSA-4w3w-2rp5-g8jm) |
| @xmldom/xmldom | moderate | `>=0.7.0 <=0.8.14` | [GHSA-6gmq-8vp8-gcm6](https://github.com/advisories/GHSA-6gmq-8vp8-gcm6) |
| @xmldom/xmldom | moderate | `>=0.7.0 <=0.8.14` | [GHSA-6h8r-xr42-gp59](https://github.com/advisories/GHSA-6h8r-xr42-gp59) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-8344-3jmq-59r6](https://github.com/advisories/GHSA-8344-3jmq-59r6) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-93r5-fhx6-vmg9](https://github.com/advisories/GHSA-93r5-fhx6-vmg9) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-965w-775f-mr7g](https://github.com/advisories/GHSA-965w-775f-mr7g) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-c7q8-3ch8-vqpv](https://github.com/advisories/GHSA-c7q8-3ch8-vqpv) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.13` | [GHSA-w2rr-34g9-rvrj](https://github.com/advisories/GHSA-w2rr-34g9-rvrj) |
| @xmldom/xmldom | high | `>=0.7.0 <=0.8.14` | [GHSA-x4fp-j954-r2f4](https://github.com/advisories/GHSA-x4fp-j954-r2f4) |
| dompurify | moderate | `<=3.4.12` | [GHSA-55q2-fjhq-7xh7](https://github.com/advisories/GHSA-55q2-fjhq-7xh7) |
| js-yaml | high | `>=3.0.0 <3.15.2` | [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) |
| js-yaml | high | `>=3.0.0 <3.15.1` | [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj) |
| postcss | moderate | `<=8.5.22` | [GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp) |
| sharp | high | `<0.35.4` | [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) |
| undici | high | `>=7.0.0 <7.29.0` | [GHSA-4cwx-7wf7-3272](https://github.com/advisories/GHSA-4cwx-7wf7-3272) |
| undici | moderate | `>=7.0.0 <7.29.0` | [GHSA-8xcm-r25x-g524](https://github.com/advisories/GHSA-8xcm-r25x-g524) |
| undici | moderate | `>=7.0.0 <7.29.0` | [GHSA-jr45-8vmc-qm54](https://github.com/advisories/GHSA-jr45-8vmc-qm54) |
| undici | moderate | `>=7.0.0 <7.29.0` | [GHSA-m8rv-5g2x-5cg5](https://github.com/advisories/GHSA-m8rv-5g2x-5cg5) |
| undici | moderate | `>=7.0.0 <7.29.0` | [GHSA-v3r7-h72x-cjcm](https://github.com/advisories/GHSA-v3r7-h72x-cjcm) |
| baseline-browser-mapping | moderate | `>=2.0.0 <2.11.0` | [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv) |
| fast-uri | high | `>=3.1.3 <3.1.6` | [GHSA-5jgf-p345-68v8](https://github.com/advisories/GHSA-5jgf-p345-68v8) |
| fast-uri | high | `>=3.0.0 <3.1.6` | [GHSA-f65p-4m7j-42xc](https://github.com/advisories/GHSA-f65p-4m7j-42xc) |
| fast-uri | high | `>=3.1.2 <3.1.6` | [GHSA-fph4-wmhf-6fwf](https://github.com/advisories/GHSA-fph4-wmhf-6fwf) |
| fast-uri | high | `>=3.0.0 <3.1.6` | [GHSA-jqff-g426-hqxp](https://github.com/advisories/GHSA-jqff-g426-hqxp) |
| hono | moderate | `>=4.12.0 <4.12.34` | [GHSA-54fx-42gc-7vw4](https://github.com/advisories/GHSA-54fx-42gc-7vw4) |
| hono | low | `>=4.7.0 <4.12.34` | [GHSA-79qm-7rj5-m7r9](https://github.com/advisories/GHSA-79qm-7rj5-m7r9) |
| hono | moderate | `<4.12.34` | [GHSA-8j4g-w8fx-2239](https://github.com/advisories/GHSA-8j4g-w8fx-2239) |
| hono | moderate | `<4.13.5` | [GHSA-crvj-82cr-hjcx](https://github.com/advisories/GHSA-crvj-82cr-hjcx) |
| hono | moderate | `>=3.8.0 <4.12.34` | [GHSA-f23p-vx2j-j53r](https://github.com/advisories/GHSA-f23p-vx2j-j53r) |
| hono | moderate | `<4.13.5` | [GHSA-g6gw-c38x-mqfc](https://github.com/advisories/GHSA-g6gw-c38x-mqfc) |
| hono | moderate | `<4.13.5` | [GHSA-gqvv-2mrq-wpjv](https://github.com/advisories/GHSA-gqvv-2mrq-wpjv) |
| nanoid | high | `<3.3.18` | [GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8) |
| qs | moderate | `>=2.2.5 <6.16.0` | [GHSA-4mjr-xmp4-gh2g](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g) |
| qs | moderate | `>=6.14.2 <=6.15.3` | [GHSA-x5fp-wj9c-mxmx](https://github.com/advisories/GHSA-x5fp-wj9c-mxmx) |

The sharp advisory links upstream [GHSA-g89c-p67h-r497](https://github.com/advisories/GHSA-g89c-p67h-r497) and [GHSA-2jg2-4ch7-h545](https://github.com/advisories/GHSA-2jg2-4ch7-h545).

Existing dev-only cache matches remain: Browserslist 4.28.6 ([GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx), [GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g)) and Vitest/@vitest/mocker 4.1.10 ([GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)). They were already dev-only before this change. This production-focused change does not claim a clean all-dependencies audit.

## Executed commands and results

Environment: macOS arm64, Node **v26.5.0**, npm **11.17.0**. Temporary cache/logs/install staging were under `/tmp/r39-*`. Public npm metadata was copied to a writable temporary npm cache using npm's cacache library without changing response bytes or metadata. Initial offline `npm view` attempts returned `ENOTCACHED`; cached install metadata was inspected directly instead. Provider credentials and secret configuration were not accessed.

npm generated the lockfile, in sequence:

```sh
# With Next 16.3.5: exit 1, offline @next/env ETARGET.
npm install --package-lock-only --offline --ignore-scripts --cache=/tmp/r39-npm-cache --no-audit --no-fund

# Select the cached patched release, then regenerate: both exit 0.
npm pkg set dependencies.next=16.3.4 --workspace human-calendar --cache=/tmp/r39-npm-cache
npm install --package-lock-only --offline --ignore-scripts --cache=/tmp/r39-npm-cache --no-audit --no-fund

# Target the identified transitives/overrides: both exit 0.
npm update baseline-browser-mapping fast-uri hono nanoid qs --package-lock-only --offline --ignore-scripts --cache=/tmp/r39-npm-cache --no-audit --no-fund
npm update @xmldom/xmldom dompurify js-yaml undici --package-lock-only --offline --ignore-scripts --cache=/tmp/r39-npm-cache --no-audit --no-fund
```

Lock generation omits lifecycle execution and the implicit network audit because it operates on metadata only. The requested audit/tests were executed separately; no test/check was disabled. `npm audit fix --force` was not used.

| Check | Actual result |
| --- | --- |
| Initial `npm audit --omit=dev --json` | Failed: `ENOTFOUND`; no vulnerability count returned. The wrapper printed the error JSON and exited 0; its status is not an audit pass. |
| Final `npm audit --omit=dev --cache=/tmp/r39-npm-cache --fetch-retries=0` | **Exit 1**, `ENOTFOUND registry.npmjs.org`, audit endpoint error. |
| `npm ls --all --omit=dev --package-lock-only --cache=/tmp/r39-npm-cache` | **Exit 0**; production lock tree resolves without invalid/missing dependency errors. |
| Clean install in `/tmp/r39-clean-install`: `npm ci --offline --cache=/tmp/r39-npm-cache --no-audit --no-fund` | **Exit 1**, `ENOTCACHED` for undici-7.29.1.tgz. Exact workspace manifests/lock were copied into staging and available compatible cached tarballs supplied. An earlier `--prefix` invocation from the original workspace failed workspace resolution with EUSAGE; retrying with staging as cwd passed lock consistency and reached extraction. |
| `npm run test:shared` | **Exit 0**: domain, SDK and prompt-kit suites passed. |
| `node --test packages/life-horizon/*.test.mjs` | **Exit 0**: 21 tests passed, zero failed/skipped. |
| `npm test --workspaces --if-present` | **Exit 1**: 153 files passed, 1 failed; **2,196 tests passed, 1 failed**, 2,197 total. `apps/web/__tests__/framework-security-migration.test.js:17` asserts obsolete Next pin `16.2.11`; actual manifest is `16.3.4`. The test was not edited/skipped/disabled: it is outside the four allowed paths. Other workspaces have no package-level test script; shared/life-horizon suites were run separately above. |
| `npm run build --workspace human-calendar` | **Exit 0**, compiled and generated 80 pages using **preinstalled Next 16.2.11**, not the patched lock. Baseline build evidence only. |
| Node assertions comparing original/final lock and manifests | **Passed**: all six workspace links unchanged; SheetJS URL/version/integrity unchanged; overrides resolve exactly; env/SWC versions align; no existing dependency's dev classification changed; registry entries retain integrity values. |

The table above records the **first attempt**, before the retry's updated installation. Its build/test results do **not** validate updated dependency binaries. The retry below supersedes the earlier installed-version and build/test status. No real-browser or PostgreSQL integration results are claimed.

## Verifier retry: actual patched installation

The retry uses Node **v26.5.0** (`/opt/homebrew/Cellar/node/26.5.0/bin/node`) and npm **11.17.0**. Reading installed package manifests confirmed that all thirteen selected packages in the version table now match the lock, including Next/@next/env **16.3.4**, sharp **0.35.4**, undici **7.29.1**, and PostCSS **8.5.28**. The installation was already present at retry start; no successful clean installation is claimed for this sandbox.

Live `npm view next@16.3.5 version engines dependencies optionalDependencies peerDependencies --json --fetch-retries=0 --cache=/tmp/r39-retry-cache` still exited **1**, `ENOTFOUND registry.npmjs.org`. Read-only inspection of the public npm cache again found Next **16.3.5**, but @next/env and @next/swc-darwin-arm64 metadata still ended at **16.3.4**. The official AVIF advisory and 16.3.5 release were reopened successfully. The consistent, patched **16.3.4** graph is retained for the documented resolution limitation; missing companion metadata was not fabricated.

Executed again with the final manifests:

```sh
npm install --package-lock-only --offline --ignore-scripts --cache=/tmp/r39-npm-cache --no-audit --no-fund
npm ls --all --omit=dev --package-lock-only --cache=/tmp/r39-npm-cache
```

Both exited **0**. npm regenerated the lock without further changes. Node assertions against `git show HEAD:package-lock.json` passed for all six workspace links, unchanged SheetJS URL/version/integrity, unchanged existing dependency dev classifications, exact override resolution, matching web/root PostCSS pins, consistent Next companion versions, and registry integrity fields. Comparing the final production lock against the **41 saved advisory records** returned **zero matching production ranges**; this limited cached comparison is not a live audit result.

| Retry check | Actual result |
| --- | --- |
| `npm audit --omit=dev --json` | Audit reported `ENOTFOUND registry.npmjs.org`; no vulnerability count. The diagnostic wrapper printed JSON and exited 0, which is not an audit pass. |
| Exact verifier command: `npm audit --omit=dev --audit-level=moderate && npm run ci:all && npm run build --workspace human-calendar` | **Exit 1** at the live audit endpoint. Shell short-circuiting prevented CI/build in this invocation; they were run independently below. |
| `npm run ci:all` | Initial executions exited **1** at `check:workspace-report` with `workspace status report is out of date`. Later direct and npm report checks both passed without editing the report. **Final retry: exit 1** after all governance/shared checks passed, at the obsolete Next assertion in the web tests (**2,196 passed, 1 failed**). The bot/clipper commands after that failure were run separately below. |
| `npm run test:shared` | **Exit 0**: domain, SDK and prompt-kit suites passed. |
| `node --test packages/life-horizon/*.test.mjs` | **Exit 0**: **21 passed**, zero failures/skips. |
| `npm test --workspaces --if-present` | After the disk-space retry: **exit 1**, **153 files passed, 1 failed; 2,196 tests passed, 1 failed**. Only failure: `apps/web/__tests__/framework-security-migration.test.js:17` expects Next `16.2.11`, receives `16.3.4`. All tests remained enabled and unchanged. |
| `npm run build --workspace human-calendar` | **Exit 0 on Next 16.3.4 (Turbopack)**. Compilation, TypeScript stage and generation of **80/80 pages** succeeded. This validates the patched installed build, unlike the first attempt. |
| `npm run test:bot && npm run test:clipper && npm run test:safari-clipper` | **Exit 0**: **22 bot tests passed**, Chrome and Safari knowledge-contract tests passed. Generated contracts remained unchanged. |
| `git diff --check` | **Exit 0**. |

Temporary-volume exhaustion initially prevented log creation and caused **152 web suites to fail during loading**, with only 64 tests executed. Eight disposable registry tarball copies larger than 5 MB were removed from this task's `/tmp/r39-npm-cache` through npm's cacache API, freeing **125,612,902 bytes**. Registry metadata, installed dependencies, source and tests were retained. The entire workspace test command was then rerun, yielding the 2,196-pass/1-fail result above. No test filter, skip, config change or environment feature flag was used.

## Remaining risk and parent handoff

The final lock and retry installation remove the identified vulnerable version ranges. The live production audit remains unverified because registry DNS is unavailable. The optimizer, document/HTML parsers and HTTP helpers remain runtime dependencies with potentially reachable inputs; no reachability exemption is claimed, and unavailable current audit data must not be interpreted as proof that no additional vulnerabilities exist. Node 22/24 compatibility and real-browser/PostgreSQL behavior remain for the parent gate.

Before deployment, the parent must perform an online clean install, obtain a successful live production audit, update the obsolete exact-version test assertion under its authorized scope, and rerun the exact verifier command plus the full real-browser/PostgreSQL Node 22/24 gate. If selecting 16.3.5, resolve its complete companion graph through npm and repeat validation. Changing the test, refreshing any out-of-scope generated workspace report, running the parent gate and deploying are outside this task's allowed scope. A green exact verifier result cannot honestly be produced within the four-file scope while the test requires a vulnerable framework pin.

Only `package.json`, `apps/web/package.json`, `package-lock.json` and this document changed. No auth/API/business code, feature flags, migrations, provider secrets, commits, pushes or deployments were changed/performed.


Parent recovery scope: retained the four reviewed builder artifacts and updated
the obsolete exact-version regression assertion from vulnerable Next16.2.11 to
the selected patched16.3.4. The assertion remains strict. The osstack parent now
performs an online npm ci before audit, full workspace tests and production build;
its evidence belongs to this recovered revision, not the earlier sandbox runs.
Final merged Node22/24 browser/PG verification and Fable audit still apply.
