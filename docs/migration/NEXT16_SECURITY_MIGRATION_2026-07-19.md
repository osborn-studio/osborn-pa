# Next 16 / React 19 security migration — 2026-07-19

## Outcome

The PA web workspace has moved from Next 14 / React 18 to the supported Next 16 / React 19 runtime. The production dependency audit moved from 12 findings (7 high, 5 moderate) to zero findings without suppressing the audit.

No production deployment, database migration, Vault content mutation, or auth-policy change is part of this migration.

## Pinned runtime and dependency changes

| Surface | Before | After |
| --- | --- | --- |
| Node contract | implicit | `>=22.0.0` |
| Next.js | `14.2.35` | `16.2.11` |
| React / React DOM | `18.x` | `19.2.7` |
| next-intl | `3.26.x` | `4.13.2` |
| Pretext | `0.0.3` | `0.0.8` |
| SheetJS | npm `0.18.5` | official fixed tarball `0.20.3` |
| jsdom | `29.0.x` | `29.1.1` |
| PostCSS | floating `8.x` | `8.5.20` |

Compatible transitive overrides pin patched releases for Axios, xmldom, DOMPurify, follow-redirects, form-data, js-yaml, PostCSS, sharp, @swc/helpers, and undici. `npm audit --omit=dev` remains an executable release gate through `npm run audit:prod`.

2026-07-25 landing update: Next moved to `16.2.11` (middleware/proxy bypass advisory line), sharp overridden to `0.35.3` (libvips CVE-2026-33327/33328/35590/35591), `@swc/helpers` overridden to `0.5.23` to satisfy `@swc/core >=0.5.17`, and the Node contract raised to `>=22.0.0` because the locked `@supabase/*` 2.110.x line requires Node 22.

## Framework migrations

- The request boundary moved from `middleware.js` / `middleware()` to the Next 16 `proxy.js` / `proxy()` convention.
- The root page now awaits the App Router `searchParams` promise.
- Existing async `cookies()` usage already satisfied the Next 16 dynamic-request API contract.
- The application now builds with Turbopack, with no build warning.

Reference basis:

- <https://nextjs.org/docs/app/guides/upgrading/version-16>
- <https://react.dev/blog/2024/04/25/react-19-upgrade-guide>
- <https://docs.sheetjs.com/docs/getting-started/installation/frameworks/>

## Additional reachable-path hardening

The authenticated `/api/obsidian-write` route previously used a string-prefix test to confine writes. A path such as `../vault-copy/note.md` could pass if the sibling directory shared the Vault prefix. The replacement checks lexical containment and resolves the closest existing ancestor, rejecting absolute paths, null bytes, same-prefix siblings, final symlinks, and symlinked-parent escapes.

This is defense in depth for a privileged integration route. The remaining time-of-check/time-of-use race requires a concurrently compromised local filesystem actor; it is not exposed to an unauthenticated caller because the route still enforces privileged auth first.

## Verification evidence

- `npm run audit:prod`: 0 vulnerabilities.
- `npm run test:all`: 116 Web test files / 1,470 tests, plus shared packages, bot (21 tests), both clippers, and governance — all pass.
- `npm run build --workspace human-calendar`: Next `16.2.11` Turbopack production build passes with no warning.
- Real Chromium production smoke: `/` redirects to `/login`; title and login controls render; console warnings = 0; page errors = 0; Safari clipper health endpoint = 200.
- New path-security regression: normal nested write accepted; same-prefix sibling traversal and symlink-parent escape rejected.

## Rollback

Rollback is code-only because there are no data or schema changes:

1. Restore the prior application revision (`1cd5b01`) or revert this migration commit.
2. Run `npm ci` from the restored lock file.
3. Rebuild the web workspace and run `npm run test:web`.
4. Confirm `middleware.js` is present again before starting the previous Next 14 build.

Do not mix the old lock file with the new package manifests. If production rollback is ever required, preserve logs and the failed artifact before replacing it.

## Follow-up debt

- The repository still depends on deprecated `@vercel/kv`; migration to the existing Upstash Redis integration is a separate P1 item.
- The authenticated workspace was not exercised with production credentials during this local migration. Unit coverage and the unauthenticated browser boundary passed, but a staging authenticated smoke remains a deployment prerequisite.
- npm install-script approvals are managed by the local npm policy; the build passed without broadening script permissions.
