# ui-goals

Goal board: add, persist, complete, role split.

## Sub-features

- add card -> POST /api/life/goals 201
- row in `goals` (column_name=today, done=false)
- reload keeps card
- hover 完成目标 -> PATCH 200, row done
- reload shows 取消完成
- B sees no A goal and the 需要管理员权限 banner

## How to get to it (user POV)

Log in as A, open `/goal` (also `/workspace`). Columns 今日目标 ...; 添加卡片 opens a textarea.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-goals
```

`get_by_label('在今日目标添加卡片')`, `get_by_label('输入要添加到今日目标的目标')` then Enter; card is `.goal-card-shell`; DB side effect read from the stand-in Postgres on :55439.
Evidence: `$VERIFY_ROOT/evidence/<stamp>-ui-goals/summary.json` (PASS = the end state above was observed).

## Gotchas

`/api/life/*` needs `LOCAL_FIRST_CANONICAL=enabled` (launch sets it) else 503. Life routes are admin-only by design, so B is told 需要管理员权限.
