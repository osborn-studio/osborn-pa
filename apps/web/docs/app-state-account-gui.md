# Opt-in account-scoped GUI lifecycle (bounded R42/R44 slice)

Base: `3ae776f`. This connects the existing verified-principal server contract
and `createScopedAppStateSession` to ProjectPriorityMatrix and MilestoneView.
It is a partial GUI slice, **not completion of R42/R44, beta acceptance, or a
production rollout**. No data migration, deployment, login/global-auth changes,
or production flag changes are included.

## Activation: default OFF

Both panels accept this exact default:

```jsx
accountScoped = process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED === 'on'
```

Absent, `off`, `true`, or any value other than the exact string `on` leaves the
old behavior enabled. Next public environment variables are build-time inputs;
production builds must keep this flag OFF pending the gates below. For isolated
testing, use `<ProjectPriorityMatrix accountScoped />` or
`<MilestoneView accountScoped />`. Explicit `accountScoped={false}` selects the
legacy path outside a scoped context, even if the environment default is on.
The flag controls rollout; it is **not authentication or authorization**.

A panel already under an account context uses that context, including when a
caller supplies false. Mixing a legacy child into a verified account subtree
would expose the global cache. Landscape explicitly propagates its matrix's
mode, so explicit true works with the environment OFF and nested milestones
share the same capability/session and one SDK subscription. Neither standalone
boundary depends on AppShell being enabled.

## Identity and callback contract

`AppStateAccountBoundary` exports `useAppStateAccount`. It defaults to the real
`getBrowserSupabase().auth` SDK and the existing scoped session factory. It
subscribes **before** scheduling `auth.getUser()`. Only a successful getUser
response containing a valid principal grants a session. There is no getSession,
owner-default, cached-identity, or auth-event-only authentication path.

Auth callbacks are synchronous. They schedule verification in a later timer
turn, outside the SDK callback and its promise chain. SIGNED_OUT, a different
principal, and inconclusive events synchronously revoke the prior capability
before notifying React. Each request/callback captures its own capability;
`isCurrent()` never points an old callback at a new account. Event-expected B
rejects a subsequently returned A, and generation fences discard earlier
verification results/rejections. Same-verified-principal TOKEN_REFRESHED,
INITIAL_SESSION, and SIGNED_IN reverify on the scheduled timer without replacing
the existing capability, epoch, unsaved form, or selected editor while pending
or after same-principal success. The installed Supabase SDK can emit SIGNED_IN
again when recovering an existing session or refocusing a tab. Preservation
requires a valid event UUID matching an already verified capability; the event
alone never grants identity. A mismatched, erroneous, null, or timed-out getUser
result still revokes it. Repeated events supersede prior verification generations;
late results or rejections cannot restore or revoke the current generation.

Verification has a 15-second deadline even when getUser never settles. SDK
unavailability, subscription failure, malformed user, and SDK errors show a
fixed accessible error plus **重试身份验证**, with no business children. A null
verified user or SIGNED_OUT shows **请先登录后使用此视图。** No business cache read
or private request occurs before verification. Error messages never include
native errors, identities, tokens, titles, or other data-bearing payloads.

Retry replaces the subscription and verification generation. Retained callbacks
from old/failed subscriptions have no authority. Boundary layout cleanup
revokes before business-child cleanup; StrictMode creates a fresh lifecycle.
Revocation cancels pending transport/JSON waits and clears their deadline timers
when those promises unwind. Late rejection handlers remain attached. This is
logical cancellation: it cannot recall a request already accepted by a server.

A provider key changes with every new verified epoch. Account invalidation
removes all business children; the next verified epoch remounts items, modal
and inline editor drafts, selection, title, filters, Landscape navigation, and
layout state. Matrix pointer/mouse move/up listeners and notice timers are
removed on cleanup; retained drag callbacks also check the captured capability.

## Preserved behavior and storage boundaries

The small wrappers reuse existing markup and inner components. With the flag
OFF, the existing helper calls, fallback/offline semantics, global keys, and
legacy UI remain in place. Existing legacy tests are unchanged.

Scoped mode retains matrix add, rename, numeric/date editing, drag, archive,
sort, quadrant filter, split, and Landscape navigation; milestones retain
create, edit, delete, status changes, and filters. Split adjustment works but
is in-memory in scoped mode; it deliberately does not read/write the old
global split preference or global IndexedDB helper. Gantt remains its existing
static view; no Gantt account-data migration is claimed.

Only the verified principal's `pa:app-state:v1:<principal>:<key>` and associated
`:cloudmerged` keys are used by scoped transport. Legacy business keys and
flags are never scanned, imported, displayed, adopted, or deleted. No automatic
background recovery/import is performed. Scoped requests retain the expected
principal request header and verified response header contract.

Initial-read pending guards still disable business mutations. A failed GET
never grants PUT permission, even with an existing scoped cache/merged flag.
Matrix defaults are seeded only following a usable empty GET. Complete network
reads (including JSON) and PUTs keep the existing 15-second deadline. Stale
GET/JSON/PUT completions cannot update a revoked session's cache or new UI.

## Unsynced intent and full-remount limits

Cloud failure keeps best-effort edits visible in the same account mount and
attempts the scoped local cache; it **does not establish durable local saving**.
The UI reports cloud failure, never “本机已保存”. Detectable storage access/write
failure shows a cache-unavailable warning and possible loss on close/account
switch. Storage availability is not proactively probed or guaranteed.

The reused `loadSyncedList` remains last-writer-wins. A failed save after
`:cloudmerged` can leave edits in cache, then lose them on a later successful
cloud-authoritative reload. Concurrent same-principal writes, other tabs, old
writers, and server-accepted requests may still overwrite newer intent. There
is no CAS, write serialization, pending-intent journal, replay queue, durable
recovery queue, or multi-tab coordination in this slice. Matrix's existing
post-hydration save behavior is retained. Local-only form drafts are not saved.

Identity invalidation/error, account switch, retry, or full unmount can discard
unsynced forms and in-memory edits. Scoped best-effort caches do not make that
safe or recoverable. Same-principal event preservation only covers the three
verified-principal event cases above; it is not general recovery assurance.

**Visibility/BFcache revalidation is an unimplemented future gate.** This slice
does not attach visibilitychange/pageshow handlers and must not be represented
as safe for restored/suspended tabs without an auth event. A future integration
must fail closed on return while preserving/quarantining unsynced intent, rather
than silently remounting it away. Native browser acceptance is still required.

## Verification and remaining rollout gates

Actual RED runs demonstrated pre-verification business rendering/missing
lifecycle, stale subscription authority after retry/failure, timers surviving
unmount, and capability revocation occurring after child layout cleanup. The
SIGNED_IN regression RED run additionally failed 20 preservation cases before
the policy change (80 passed). The focused GREEN run now passes 100 tests across
`app-state-account-lifecycle.test.js` and `app-state-account-gui.test.jsx`.
The final full web run passes **168 test files / 3,387 tests**.

GUI tests use real React panels and actual scoped transport. Only the SDK
boundary, HTTP, and decorative/shared UI dependencies are mocked. Coverage
includes A/B transitions with deferred GET/JSON/PUT, synchronous revocation
before stale clicks/drag handlers, expected-B/returned-A, signout/unknown
identity, SDK/subscription errors, verification/network timeout and retry,
StrictMode/unmount, same-account form preservation, nested Landscape,
failed-read fences, storage failures, legacy-key preservation, normal business
operations, and rollout defaults. These are jsdom tests, **not native Chromium
acceptance**. Static Gantt is mocked in GUI tests and unchanged in source.

Commands:

```sh
npm test --workspace apps/web -- --run __tests__/app-state-account-lifecycle.test.js __tests__/app-state-account-gui.test.jsx
npm test --workspace apps/web
```

Production remains OFF until all applicable gates close:

- Verified legacy-cache ownership and owner-approved recovery/migration, without
  global-key adoption based merely on whoever logs in next.
- A verified pending-intent/recovery layer and same-principal CAS/concurrency
  policy; control or retirement of older global-cache/cloud writers.
- Global IndexedDB/AppShell and other app-state consumer isolation beyond these
  two panels; production login, signout, cookie, and principal-binding acceptance.
- Visibility/BFcache recovery design and native Chromium lifecycle/retained-UI
  tests by the parent process.
- Requested independent KimiK3 audit and production-owner acceptance. KimiK3
  was not run in this no-agent coding worktree; the parent must perform/record
  that audit. Commits are also delegated to the parent osstack process.
