# UI Flows — OSBORN PA `/today`, Life Horizon, Strategic Radar

The three flows below are the required Stitch UI flows from
`docs/superpowers/plans/2026-07-12-today-life-horizon-strategic-radar.md`
Task 7. Every step names the screen ID key from `screens.json` (populated
after Stitch auth is fixed — see `DESIGN_CONTEXT.md`) and the concrete
interaction, so Tasks 9, 10, and 12 can wire the same steps in production.

Conventions:
- `→` is a user-initiated transition.
- `[key]` refers to the screen key in `screens.json`.
- All copy is authoritative and matches `DESIGN_CONTEXT.md` §4.

## Flow 1 — Today → 依据 → Health Workspace → 保存 → Today 刷新

Purpose: user sees an AI decision, drills into 依据, opens the health
workspace to adjust an underlying signal or protocol, saves, and returns
to a refreshed `/today`.

Steps:

1. `[today_desktop]` — user lands on `/today`. The AI 今日决策 section
   shows four cards. User focuses the 训练与恢复 card.
2. `[today_desktop]` — user clicks 依据 chip on the 训练与恢复 card. A
   lightweight popover expands the 建议依据 panel on the right column,
   highlighting HRV 一般 + 训练负荷 偏高 with a "查看完整数据" link.
3. `[today_desktop]` → `[health_overview_desktop]` — user clicks "查看
   完整数据". Navigate to `/today/health?section=overview`. The overview
   preserves the source decision ID as query state so the return path
   works.
4. `[health_overview_desktop]` → `[health_signals_desktop]` — user
   selects the Signals tab (fixed left rail order). The HRV card is
   scrolled into view and briefly outlined by the primary focus ring.
5. `[health_signals_desktop]` — user edits an authorized upload toggle
   (e.g. "允许上传摘要级 HRV 桶") and clicks 保存. Save writes locally
   (via life-horizon web store) and calls the daily-decision API with the
   updated summary — never with raw samples.
6. `[health_signals_desktop]` → `[today_desktop]` — user clicks 返回
   Today (top-left). `/today` re-fetches the decision. The 训练与恢复
   card now shows an updated action and a mono "依据已更新 · 07:34" tag
   in the top-right corner.

Guarantees:
- Section order does not change across the flow.
- No raw HRV milliseconds are shown anywhere on `/today` — only bucket
  labels come back through `toCloudSummary`.
- If the daily-decision API fails on step 6, `/today` falls into
  `[today_error_retry_desktop]` and preserves the previous successful
  decision.

## Flow 2 — 建议转目标/日程 → 确认 → 成功 → 撤销

Purpose: user accepts an AI recommendation as a concrete goal or schedule
entry, sees a confirm dialog, receives a success toast, and can undo
within 10s.

Steps:

1. `[today_desktop]` — user clicks 加入日程 on the 训练与恢复 card.
2. `[today_desktop]` → `[suggestion_confirm_desktop]` panel A — a
   centered modal appears with:
   - 决策摘要 block: category chip, title, 依据 recap.
   - Editable target field defaulting to 18:00, duration 30 分钟.
   - Primary "加入日程" button + ghost 取消.
   - Small mono line "确认后写入本地日历并同步 PA Cloud（摘要级）".
3. `[suggestion_confirm_desktop]` panel A → `[suggestion_confirm_desktop]`
   panel B — user clicks 加入日程. Client sends
   `POST /api/life-horizon/actions` with `{ decisionId, target,
   idempotencyKey, confirmed: true }`. On 2xx:
   - Modal fades to opacity 0.6 then dismisses.
   - Bottom toast (glass bg, border-glow border) appears with
     "已加入日程 · 18:00 Zone 2 骑行 30 分钟", mono 10s countdown,
     ghost 撤销 button.
   - 训练与恢复 card enters an "已加入日程" state: the 加入日程 button
     is replaced by a mono "已加入 · 18:00" tag, other actions remain
     enabled.
4. `[suggestion_confirm_desktop]` panel B → `[suggestion_confirm_desktop]`
   panel C — within 10s user clicks 撤销. Client sends
   `DELETE /api/life-horizon/actions { actionId, undoToken }`. On success:
   - Toast text updates to "已撤销 · 未创建日程条目".
   - 训练与恢复 card reverts to the pre-confirmation state.
   - Countdown chip stops.

Failure paths:
- Duplicate click (network stall): the second `POST` uses the same
  idempotency key; the server returns the same actionId; UI does not
  create a second toast.
- API error before undo: toast becomes red-left-border, text
  "加入日程失败，请重试"; the decision card stays actionable.
- User closes tab before 撤销: the schedule entry persists; the audit log
  records `undo_expired`.

Mobile variant (`[suggestion_confirm_mobile]`) uses the same three states
rendered as a bottom sheet + toast above BottomNav.

## Flow 3 — Strategic Radar list → detail → 关联 → 创建行动

Purpose: user browses the radar, opens a detail, links the signal to a
goal / project / investment, and creates the recommended action.

Steps:

1. `[radar_list_desktop]` — user opens `/strategic-radar`. Filter chip
   高影响 is selected by default (URL-backed). User scans the top three
   signal cards; each card carries a status badge, 依据 summary,
   confidence pill, and relation chips.
2. `[radar_list_desktop]` → `[radar_detail_desktop]` — user clicks 查看
   详情 on a card. URL updates to `/strategic-radar/{signalId}` and the
   detail column slides in at 480px min-width; the list retains selection
   with a primary left border.
3. `[radar_detail_desktop]` — user reviews sections in fixed order:
   影响路径 → 支持证据 → 反对证据 → 决策历史.
4. `[radar_detail_desktop]` — user opens 建议动作 section and picks one
   of: 加入目标 / 加入日程 / 记录决策.
   - 加入目标: reuses the Task 11 actions API with a `goal` target,
     opens the confirm dialog (same as Flow 2 panel A but title "加入
     今日目标？").
   - 加入日程: same as Flow 2.
   - 记录决策: writes a decision-history entry (观察 / 验证 / 行动 /
     忽略) with the current user; no goal/schedule side-effect.
5. `[radar_detail_desktop]` → toast → back to `[radar_list_desktop]` —
   after confirmation, the card in the list shows a mono "已行动" tag
   and a small updated timestamp. Detail column remains open on desktop;
   on mobile the detail route pushes back to list after the toast
   dismisses.

Guarantees:
- 关联对象 kinds are limited to `goal`, `project`, `investment`; the UI
  never lets a user attach a signal to `/knowledge` or `/calendar` items
  from radar (those are handled elsewhere).
- The radar list keeps URL-backed filter and selection state so a browser
  back returns to the exact list snapshot the user left.
- No radar action can bypass the confirmation contract from Flow 2. AI
  cannot write to goals, schedule, or investments without an explicit
  confirmed click.

## Cross-flow invariants

1. Fixed section order on `/today` and `/today/health` never changes
   between flows.
2. Every AI-authored line carries a 依据 label sourced from the decision
   engine's `evidence` array; missing evidence disables the 加入 actions.
3. Every write is idempotent + reversible for 10s.
4. Focus returns to the initiating element after a modal / sheet
   dismisses (a11y contract).
5. All raw health values remain client-side; server-visible payloads use
   `toCloudSummary` output only.
