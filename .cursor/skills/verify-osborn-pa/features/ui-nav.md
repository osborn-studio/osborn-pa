# ui-nav

Every sidebar route renders.

## Sub-features

- links match the documented routes
- each route returns 200, is not bounced to /login, has page text, no `pageerror`, no unexpected 5xx

## How to get to it (user POV)

Log in as A; the sidebar (`aside a[href]`, 20 links) is on every page.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-nav
```

`drive.py` reads the hrefs from the DOM and visits each; 5xx from routes in `EXPECTED_5XX` are logged BLOCKED with the reason.
Evidence: `$VERIFY_ROOT/evidence/<stamp>-ui-nav/summary.json` (PASS = the end state above was observed).

## Gotchas

`/today` calls `/api/knowledge-briefing`, which 500s on the stand-in (`saved_urls.digest` missing from the local baseline): recorded BLOCKED, not PASS. There is no `/journal`; 日记 is `/workspace?view=diary`.
