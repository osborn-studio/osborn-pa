# Browser verification evidence — scope note (2026-07-12, Fable 5 CTO)

`verify-radar-redesign.mjs` ran unauthenticated against the dev server. Because
`/workspace`, `/today`, `/today/health` and `/strategic-radar` are session-only,
every probe rendered the login-gated shell — the PNG files in this directory
therefore capture the login state, not the authenticated page bodies (hence the
near-identical file sizes per viewport).

What this evidence DOES establish:

- all four canonical routes respond 200 and render at 1440×1000 and 390×844
- zero horizontal overflow at both viewports
- focus-visible tokens present in the rendered CSS
- production build serves the routes (no runtime crash at mount)

What it does NOT establish (known residual risk, carried to the final CTO
review): authenticated visual layout of the four surfaces. Module order,
ARIA structure and fixed-layout rules ARE covered by the unit/DOM contract
suites (`today-command-center`, `health-workspace`, `strategic-radar-*`,
1296 tests green), but a human-eye pass over the logged-in UI still needs the
owner's session. Follow-up: log in as owner, re-run
`node scripts/verify-radar-redesign.mjs` with a stored session state, and
replace these screenshots.
