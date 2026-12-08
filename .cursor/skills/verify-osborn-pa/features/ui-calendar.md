# ui-calendar

Week view with seeded event and task, view switching, isolation.

## Sub-features

- seeded event title visible
- seeded task visible
- view buttons switch
- B sees none of A's

## How to get to it (user POV)

Log in as A, open `/calendar`; buttons 日 / 3日 / 周 / 月.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-calendar
```

`get_by_role('button', name=view, exact=True)`; titles come from `seedUsers` (`eventTitle`, `taskTitle`).
Evidence: `$VERIFY_ROOT/evidence/<stamp>-ui-calendar/summary.json` (PASS = the end state above was observed).

## Gotchas

External calendar feed URLs are BLOCKED (need external accounts). B also gets the demo board banner here.
