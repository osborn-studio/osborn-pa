**Independent audit — db842d3, production scope only**

**1. Origin guard (`apps/web/app/api/knowledge-brain/route.js`)**

The change replaces the derived request-URL origin with an explicitly configured one when `PA_READER_PUBLIC_ORIGIN` is set, falling back to prior behavior otherwise. Given that the env var is trusted server config, this is not a trust-boundary regression: an operator who can set it can already configure the app arbitrarily. The comparison is sound — `new URL(x).origin` normalizes scheme/host/port and drops path and trailing slash, so a value like `https://reader.example.test/` compares correctly against a browser-sent `Origin`. Browser `Origin` headers are already lowercase-normalized, so the case-sensitive string compare is fine in practice.

Notable properties, none of which I consider P0/P1:

- **Fail behavior on a malformed env value.** A non-URL `PA_READER_PUBLIC_ORIGIN` throws inside the `try`, so every POST becomes an error response. That fails closed, not open, and surfaces immediately at first request rather than silently. It is a config-validation gap (ideally validated at module load), not a security defect.
- **Single origin only.** When set, the configured origin becomes the *only* accepted one; requests arriving directly at the Next host are then rejected. That is a tightening, and correct for the proxied deployment described, but it means a topology serving both a proxy hostname and a direct hostname needs a list rather than a scalar. Worth documenting as a deployment constraint.
- **Missing-`Origin` requests still pass** (`if(origin && ...)`). Unchanged from before this commit, and the `application/json` content-type check plus `identity(request)` still stand between an unauthenticated caller and any effect, so simple-form CSRF remains blocked. Flagging only because the commit invites attention to this line; it is not a regression introduced here.

**2. React callback (`apps/web/app/knowledge/page.js`)**

`useCallback((ws) => { setActiveWorkspace(ws); setPage(1); }, [])` with an empty dependency array is correct: both are `useState` setters with stable identity across renders, so there is no stale-closure hazard and no missing dependency. Behavior is byte-for-byte identical to the previous inline arrow; the only change is referential stability of the prop passed to `WorkspaceSwitcher`, which is the point. `useCallback` is imported. No issue.

**Verdict**

No concrete P0 or P1 in the production changes. Both are narrow, behavior-preserving where intended and fail-closed where not. Highest-severity item I found is P3: validate `PA_READER_PUBLIC_ORIGIN` at startup rather than per-request, and decide explicitly whether a multi-origin list is needed.

**Caveats**

- This is a static review of the diff as provided. I ran nothing and verified nothing dynamically; the reported 1719 passing tests, passing build, and browser/PostgREST/PG walkthrough are your results, not mine, and I take them as context rather than as evidence I confirmed.
- The accompanying test changes are out of scope per your instruction; I note only that `knowledge-list-workspace-filter.test.js` asserts against source text, so it will break on cosmetic reformatting of that line. Pre-existing style, not introduced here.
- As you state, the signed-session adapter means this review says nothing about production authentication. The origin check is a defense-in-depth layer whose value depends on that separate, unproven layer.
