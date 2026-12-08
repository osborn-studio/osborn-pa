# ui-knowledge

Knowledge library, reader, review queue and daily summary, per-user.

## Sub-features

- A's article listed
- reader opens
- `/review` shows `<marker> review reason`
- `/summary` shows `N 项待办`
- B sees only B's rows

## How to get to it (user POV)

Log in as A: `/knowledge` (library, click an article to open the reader), `/review`, `/summary`.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-knowledge
```

`get_by_text(A['title']).last.click()` opens the reader; markers `alpha-secret-<hex>` / `bravo-secret-<hex>` must never cross users.
Evidence: `$VERIFY_ROOT/evidence/<stamp>-ui-knowledge/summary.json` (PASS = the end state above was observed).

## Gotchas

Briefing generation, translate/TTS, clipper in a real browser are BLOCKED.
