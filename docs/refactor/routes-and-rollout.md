# R04.01 — navigation model and server rollout policy

This increment adds exactly four files: `apps/web/lib/shell/routes.js`,
`apps/web/lib/shell/rollout.js`,
`apps/web/__tests__/shell-routes.test.js`, and
`docs/refactor/routes-and-rollout.md`.
It does not mount AppShell, change routes or the default landing, alter business
data, add dependencies, or deploy. Commits belong to the parent osstack process.

Source: section 3.1 of
`/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/research/refactor-plan-2026-09-13/OSBORN-PA-重构技术产品开发测试验证方案.md`,
the actual `apps/web/app/**/page.*` inventory, `AppHeaderNav.jsx`, `BottomNav.jsx`,
`TideCalendar.jsx`, `lib/supabase/server.js`, and API auth helpers
`auth/resolve-user.js`, `auth/integration-auth.js`, `knowledge/reader-rollout.js`.
The plan's proposed Today default and `/pa` route are not implemented here.

## Actual navigation contract

| Group | Existing entries | Source and conditions |
| --- | --- | --- |
| Today | `/today` | `today/page.js` mounts TodayCommandCenter |
| Action | `/workspace`, `/goal`, `/calendar`, `/workspace?view=priority`, `/workspace?view=matrix` | Page wrappers mount TideCalendar; query variants use its existing shell view reader |
| Knowledge | `/knowledge`, `/knowledge/reader` | Existing library tools and implemented reader page; reader retains its separate `KNOWLEDGE_READER_V2` page/API gates |
| More | `/workspace?view=diary`, `/summary`, `/review`, `/strategic-radar`, `/today/health`, `/settings/account`, `/settings/clipper`, `/portal`, `/clip` | Existing diary component and actual standalone pages; API authorization and configuration requirements still apply |

Knowledge's queue/filter/reading tools remain in their existing pages; this
model invents no queue, discovery, notes, processing, or PA routes. Review's
existing `/review?lane=knowledge` and `?lane=execution` links remain aliases of
the More/review leaf. Health section queries and radar anchors stay with their
own leaves. The reader's `requiresCapability: 'knowledge-reader-v2'` metadata
requires the future consumer to respect its independent server decision; a
page file's existence does not imply it is enabled for every user.

PA is capability metadata with `available: false`, a reason, and **no href**.
The existing search and settings/integration menus are callback capabilities,
not fake pages. They require bindings before a future shell presents controls.
Authentication pages `/login`, `/register`, `/auth/reset` remain outside the
product navigation. Every other current page is represented, including aliases.

| Existing workspace query | Actual view | Active leaf/group |
| --- | --- | --- |
| absent, empty, unsupported, `workspace` | workspace | workspace / Action |
| `board` | board | goal / Action |
| `schedule` | schedule | calendar / Action |
| `priority`, legacy `gantt` | priority | priority / Action |
| `matrix` | matrix | matrix / Action |
| `diary` | diary | diary / More |

`resolveNavigation(existingHref)` returns `{ groupId, leafId, href }`, with
`href` byte-for-byte unchanged, or null for unknown/non-local/malformed inputs.
Pass pathname, query and hash together. Exact page matching avoids prefix
collisions (`/today/health` is More/health; `/todayish` is unknown). Query values
are case sensitive and exact; unrelated filters, dates, canonical IDs and
anchors do not change ownership. One trailing slash is accepted for matching.
TideCalendar takes the first repeated `view`; `/` treats repeated views as an
array and falls back to workspace. Dedicated `/goal` and `/calendar` ignore
`view` just as their existing surfaces do.

Existing `/morning` is classified Today because its page already calls
`permanentRedirect('/today')`. Existing `/` still redirects to `/workspace`,
forwarding only a supported single `view` in its current implementation. The
model classifies these aliases without performing that redirect or reproducing
its query reconstruction. It preserves even unrelated input query/hash bytes;
it does not fix or claim end-to-end preservation by the old redirect handlers.
Future navigation must use the existing href/return context rather than
reconstructing a deep link from a group's default URL.

Groups and leaves have stable, distinct IDs and plain-text `label`/`ariaLabel`.
A future renderer may supply an optional text badge; no badge count is fetched
here. Render text normally, never as HTML. Use the active leaf for
`aria-current="page"`; use group membership separately for expanded/selected
navigation. Actual focus, keyboard behavior and accessible rendering await
AppShell implementation.

## Strict server policy

`paShellEnabled(serverAuthenticatedUserId, config = process.env)` evaluates
fresh on every call. Injecting config replaces the entire environment, so tests
cannot accidentally inherit deployment configuration.

| Server configuration | Result for a validated user UUID |
| --- | --- |
| `PA_SHELL_V3` unset, empty, `off`, or any unrecognized value | Disabled |
| `PA_SHELL_V3=owner` | Exact UUID identity match with validated `OWNER_USER_ID` |
| `PA_SHELL_V3=allowlist` | Exact membership in comma-separated `PA_SHELL_V3_ALLOWLIST`; no implicit owner |
| `PA_SHELL_V3=on` | Only `NODE_ENV=development` or `test`; production, unset and unknown environments reject |

UUIDs follow the existing reader convention: hyphenated hexadecimal, versions
1–8, RFC variant 8/9/a/b; case is normalized. Identity and owner configuration
must be valid UUID strings. Allowlist entries trim surrounding whitespace and
ignore invalid entries; wildcard, prefix and semicolon matches never grant
access. Missing or malformed identity **always disables**, including `on`.
Unlike `knowledgeReaderEnabled()`, this helper has no identity-free availability
mode. It is a rollout predicate, not an authenticator.

The future server integration must obtain the identity from a successful
`(await getServerSupabase()).auth.getUser()` on the current request. On an auth
error, missing user, expired session or exception, pass no identity and disable.
Do not trust `getSession()`, cookie payloads, URL IDs, client-provided IDs, bearer
to owner conversion, or `resolveUserIdOrOwner` fallback for shell identity.
Keep the existing authenticated server requirement even in development.

Use request-specific server evaluation; do not cache or statically generate an
owner decision for other users. Sign-out/session expiry must invalidate the
client decision and private view state; login/account changes must refresh the
server decision and clear state belonging to the previous account. The helper
has no cached identity, but those future integration lifecycle hooks remain
unimplemented. Only the resulting boolean may cross to the client. The helper
imports Next's `server-only` build guard; the client-safe navigation module has
no environment reads or imports from server policy. No `NEXT_PUBLIC_` flag is
introduced. Installed Next already supplies the guard alias, so no dependency
is added.

Visual navigation grants **no API permission**. Retain current privileged
legacy API owner-session restrictions (and their existing private integration
credential path). An invite can be on the shell allowlist and still receive an
unauthorized response from owner-only APIs: this is intentional until a later
authorization design. Do not weaken `privilegedAuth`, owner filters or RLS to
make an invited shell appear functional.

## Executed verification and remaining gates

Run from the repository root:

```sh
cd apps/web
../../node_modules/.bin/vitest run __tests__/shell-routes.test.js
../../node_modules/.bin/vitest run __tests__/shell-routes.test.js __tests__/knowledge-reader-rollout.test.js __tests__/integration-auth.test.js
```

Local execution on 2026-09-13: **120 tests passed in 3 files**, including
**90 tests in the new suite**. No browser, deployed API or database was exercised.

The new suite executes the model and strict flag with real imports, including
boundary/query/hash behavior, malformed UUIDs, missing identity, cross-owner
denial, allowlist semantics, production rejection, configuration injection and
per-call recomputation. It also executes the existing `privilegedAuth` with an
injected authenticated invite identity and verifies rejection despite shell
allowlisting. This is helper runtime evidence, not a real authenticated HTTP
or database test. Vitest mocks only the Next `server-only` marker; it does not
prove Next's client import rejection.

Three additional checks inventory actual page files, compare legacy navigation
hrefs, map TideCalendar's declared query values to rendered branches, and check
metadata. These are supplementary filesystem/source checks, not browser or
business-flow certification. The corrected-path test first failed on the
absent `lib/shell/routes.js` import, then passed after moving the implementation
to the required paths. Every inventory href/alias and supported root query is
also exercised against the resolver at runtime. No application code was changed
to satisfy the source checks. The previous attempt's four incorrectly named
artifacts were moved; only the four paths listed above remain as changes.

Before enabling a mounted shell, osstack must complete these gates:

- Next server integration/build: verified `getUser()` identity, private boolean
  serialization, client import guard, no cross-user cache, independent reader
  eligibility, and missing/expired/error session fallback.
- Actual HTTP/API tests with owner, invited non-owner and unrelated accounts:
  unauthenticated denial, cross-owner data isolation for reads/writes, existing
  owner-only legacy denial, reader flags, and direct API calls bypassing UI.
- Real browser tests: each retained entry, query/hash deep links, back/forward,
  refresh, relogin return context, expiry/sign-out/account switching and no stale
  private content. Check existing root/morning redirects explicitly; preserving
  the model's href alone is insufficient evidence for redirect behavior.
- Mounted shell accessibility and layout: keyboard/focus/labels/current leaf,
  pointer/touch, mobile menus and safe area, 700/701 and 863/864 breakpoints,
  resize/reduced-motion behavior and all existing business controls.
- Owner alpha before invite expansion; validate rollback to `PA_SHELL_V3=off`
  restores legacy navigation. No production rollout or broad journey completion
  is certified by this bounded increment.
