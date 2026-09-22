## Audit — PA S1 reader auth follow-up (review only; no tools run, no tests executed)

I reviewed the diff, the full `knowledge-load-all.js`, `middleware.js`, the harness, and the emitted evidence. Several items below are inferences from the diff surface — where a file's unchanged body isn't in front of me I say so explicitly rather than assert it.

### Security framing (no defect)
Removing the `NEXT_PUBLIC_INBOX_TOKEN` gate removes **no** security property. That value is build-inlined and public by definition; it was a UI affordance, never an access control. Middleware still runs `getUser()` (correctly, not `getSession()`), `/api` is deliberately excluded from the middleware gate, and the routes are stated to enforce auth independently. Direction is right.

---

### High

**H1 — `page.js` almost certainly still sends `Authorization: Bearer undefined`.**
The fix conditionalized the header in `knowledge-load-all.js`, but the diff touches only two lines in `app/knowledge/page.js` (the `fetchArticles` early return and the `!TOKEN` render guard). If `fetchArticles` — and any `knowledge-read`/`knowledge-content` call made directly from the page — still builds `headers: { Authorization: \`Bearer ${TOKEN}\` }`, then with `TOKEN` unset every request now carries the literal string `Bearer undefined` instead of no header at all. Any route that branches "bearer present → validate bearer, else → validate cookie session" will take the bearer branch and 401, and the session-only path silently never engages. This is the same class of bug the `...(inboxToken ? ... : {})` spread was introduced to fix, applied in only one of the two call sites. Confirm every header construction in `page.js` (and any sibling knowledge components) uses the same conditional spread. The harness cannot catch this — see G1.

**H2 — Cookie-session acceptance in the three API routes is asserted, not demonstrated.**
The whole change rests on `/api/knowledge-list`, `/api/knowledge-content`, and `/api/knowledge-read` accepting a Supabase cookie session with no bearer. The harness intercepts and fulfills all three, so their real auth code never executes anywhere in this evidence package. If any one of them is bearer-only, the visible outcome for a logged-in user is a reader that renders an empty list with no explanation — strictly worse than the old "未配置 INBOX_TOKEN" screen. This needs a direct read of each route handler, or a request against a running app with the route un-mocked, before the change ships.

### Medium

**M1 — 401/403 is now an unhandled, invisible failure mode.**
Both guards that produced a user-facing "未登录 / 缺少 INBOX_TOKEN" message are gone, and nothing replaced them. `loadAllArticles` throws `list_failed` with `err.status` on a non-ok list response, but the button maps that to a generic error; `fetchArticles` presumably just yields zero articles. Because middleware returns the login redirect only for page navigations — `/api` is a public prefix, so API routes answer XHR with JSON 401 — an expired session produces a blank reader, not a login prompt. Add an explicit `res.status === 401 || 403` branch in both `fetchArticles` and `LoadAllButton` that surfaces "会话已过期，请重新登录" and ideally navigates to `/login`.

**M2 — Lost regression coverage for the legacy bearer path.**
The rewritten test asserts the *absence* of `Authorization` when no token is passed. Unless an existing case elsewhere in the file asserts `Authorization: Bearer <token>` is present *when* `inboxToken` is supplied, the "preserve optional legacy bearer support" half of the stated scope is now untested, and a later cleanup could drop the spread with a green suite. Add the positive case alongside the new negative one.

**M3 — Assertions inside Playwright route handlers are unreliable.**
`assert.equal(req.headers().authorization, undefined)` sits inside the `context.route` callback. A throw there is swallowed by Playwright's handler dispatch; the route is never fulfilled, the request hangs, and the run dies later at `until()` with `Browser assertion timed out` — the actual cause is gone from the output. Push the observed headers into the existing `requests` records and assert after the interaction block, where a failure is legible.

**M4 — `node_modules` symlink assumes a hoisted monorepo layout.**
The copy excludes `node_modules` and symlinks `<root>/node_modules` into `temp/web`. `next` itself is resolved via `require.resolve` from the *original* `apps/web/scripts/bridge/`, which may find `apps/web/node_modules/next` — a path the isolated copy cannot resolve from. If the workspace ever installs per-package (pnpm, or a `.npmrc` without hoisting), the dev server starts with a binary whose peer resolution points outside its own tree, or fails outright. Symlink `apps/web/node_modules` as well when it exists.

### Low

- **L1 —** `TOKEN` in `page.js` may now be unused (or used only to feed `LoadAllButton`); if unused, `no-unused-vars` can fail a lint-gated build. The removed render guard also left a stray double blank line.
- **L2 —** `/api/knowledge-content?id=${id}` still interpolates without `encodeURIComponent`. Pre-existing, not introduced here.
- **L3 —** The harness never removes `temp`, and `output` defaults to it, so evidence can land in a directory that the OS reaps.
- **L4 —** Teardown waits on `server.once('exit')` with no timeout; a `next dev` that ignores SIGTERM hangs the script, and its child compiler processes may outlive it regardless.
- **L5 —** Reserve-then-close port selection is a TOCTOU race. Standard, acceptable, worth a retry loop if this lands in CI.

---

### Harness evidence gaps (affect what the artifact may claim)

**G1 — Header absence is checked on exactly one endpoint.** Only `/api/knowledge-read` asserts no `Authorization`. `/api/knowledge-list`, `/api/knowledge-content`, and `/api/knowledge/workspaces` are fulfilled without inspecting headers — which is precisely why H1 would sail through this harness green. Extend the assertion to every intercepted `/api/` request.

**G2 — There is no negative control, so `"session-only reader opens without NEXT_PUBLIC_INBOX_TOKEN"` is over-claimed.** The mock auth server returns the synthetic user for *any* request to `/auth/v1/user`, token or not. The reader would therefore open identically with the cookie deleted. The check demonstrates "opens without the public token," not "opens *because of* the session." Add a second pass with no cookie and the mock returning 401 for a tokenless request, asserting a redirect to `/login` — that turns the claim into a real one.

**G3 — Cross-origin requests are blanket-fulfilled with `200` and an empty body, unrecorded.** Any browser-side Supabase call to `authURL` gets an empty non-JSON 200, which `supabase-js` will fail to parse and likely swallow — so client-side session handling is untested and may be quietly broken under this harness. Separately, recording the blocked origins (and asserting the list is empty or expected) would be stronger support for the "no production credentials touched" claim than silently dropping them.

**G4 — The `requests` log in the evidence file is genuinely good.** Monotonic `expected_revision` 0→1→2→3→4, a byte-identical retry of the aborted event including `event_id` and `occurred_at`, three distinct IDs across read→unread→read, and revision 3 surviving a reload all read correctly against the CAS design. No `Authorization` appears in any recorded body. That part of the artifact supports its conclusions.

---

### Verdict

The scoped change is directionally correct and the harness is a real improvement over unit mocks — but the two blocking items are H1 and H2, and neither is covered by the evidence produced. Fix the header construction in `page.js`, confirm cookie-session acceptance by reading the three route handlers, and add the G1/G2 assertions; then this package supports its stated claim. The artifact's self-description ("UI integration evidence, NOT full stack or real account acceptance") is accurate and should be kept verbatim in the handoff — with the `checks[0]` wording softened per G2.
