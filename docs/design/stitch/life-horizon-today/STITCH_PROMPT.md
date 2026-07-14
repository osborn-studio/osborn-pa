# Stitch 3.0 Prompts — OSBORN PA Life Horizon `/today`

These prompts are the exact strings to pass as `prompt` in
`mcp__stitch__generate_screen_from_text`. When Stitch auth is unblocked
(see `DESIGN_CONTEXT.md` §"Stitch auth blocker"), replay them verbatim in
the order below, DESKTOP first for each surface, then MOBILE for those noted.

Every prompt inlines the OSBORN PA JARVIS token set with **literal values**
copied from `apps/web/app/globals.css`. The purpose is to guarantee that
generated screens do not drift toward a generic dark theme or a purple
wellness gradient. If Stitch offers alternative color suggestions in
`output_components`, refuse them and re-generate with the same prompt.

## Model + device defaults

- `modelId: GEMINI_3_1_PRO`
- Desktop prompts → `deviceType: DESKTOP`, target 1440×1000.
- Mobile prompts → `deviceType: MOBILE`, target 390×844.
- `designSystem` id: to be set after `create_design_system_from_design_md`
  is called with the DESIGN_CONTEXT (deferred until auth is fixed).

## Shared preamble (prepended to every prompt)

Do not shorten. Do not paraphrase. Stitch models drop constraints that are
not repeated.

```
Design system: OSBORN PA JARVIS — a HUD-inspired dark cockpit for a
personal AI assistant. Not wellness. Not gamified. Not consumer productivity.
No purple, no violet, no pink, no soft multi-hue gradients. No streaks,
badges, rings, hearts, moons, leaves, confetti, or celebration animation.

Palette (use literal hex values only):
- Root bg #080c12, section bg #0d1420, card bg #111a2b, elevated #162236,
  hover #1c2b42, glass rgba(13,20,32,0.85) with 12px blur.
- Borders rgba(100,210,255,0.08) default, rgba(100,210,255,0.20) hover/focus.
- Text #e0e6ed body, #7a8899 muted, #4a5568 dim.
- Accents: primary #4ecdc4 (cyan-teal), primary-glow rgba(78,205,196,0.15),
  bright #7eeee5, warm accent #e8a87c for AI highlights, semantic
  green #4ade80 / yellow #fbbf24 / red #f87171 / blue #60a5fa.

Typography: 'Satoshi','Noto Sans SC' for display; 'Plus Jakarta Sans',
'Noto Sans SC' for body; 'JetBrains Mono' for numbers, timestamps, labels.
Radii: 4/8/12px. Motion: subtle 2s cyan pulse on live status dots only;
no card entrance animations.

Accessibility: WCAG AA. Every interactive element must show a 1.5px
outline #4ecdc4 with 2px offset on :focus-visible. All icon buttons carry
aria-label. Never encode meaning by color alone.

Copy is Chinese. Use exactly these strings; do not translate or synonymize:
今日一件事 / AI 今日决策 / 依据 / 置信度 / 数据完整度 / 加入今日目标 /
加入日程 / 已执行 / 忽略 / 知识简报 / 今日日程摘要 / 打开 Workspace /
今日反馈 / 有帮助 / 无帮助 / 已执行 / 跳过 / 返回 Today / Life Horizon
健康工作区 / 战略雷达 / 高影响 / 需验证 / 观察中 / 关联目标 / 关联项目 /
关联投资 / 影响路径 / 支持证据 / 反对证据 / 决策历史 / 建议动作.

Section positions are fixed. Do not reorder cards by time of day.

Every AI-generated recommendation must show a "依据" (evidence) line
attributing it to specific signals: sleep, HRV, resting heart rate,
activity, weather, calendar load, or knowledge match.
```

---

## (a) `/today` command center — DESKTOP 1440×1000

```
{{PREAMBLE}}

Screen: OSBORN PA 今日简报 (`/today`) desktop command center.

Global header (56px, sticky, glass background #080c12ee with border-bottom
rgba(100,210,255,0.08)): left side shows a small 32×32 primary-glow tile
containing the OSBORN PA lockup and the H1 "今日简报" plus a mono
subtitle "2026年7月12日 星期日". Right side shows an icon nav bar with
five items in this exact order: Home, Today (aria-current="page", cyan
underline), Strategic Radar (radar sweep icon), Search, Settings. Each
icon is 16px with an aria-label; the active one uses #4ecdc4.

Two-column body with 24px gutter and 20px column gap, max-width 1200px
centered.

Left column (2fr):

1. 今日一件事 focus card with .hud-corners cyan half-brackets (14×14, top-
left and bottom-right, rgba(78,205,196,0.25)). Body: goal chip (primary-
glow bg, primary text, mono uppercase), title "完成 Life Horizon 领域包
的隐私投影测试" (Satoshi 20px, #e0e6ed), goal-relation line "关联目标：
Q3 AI 平台上线" in muted text, focus window "建议专注 90 分钟" mono
right-aligned, and three actions: "开始专注"(primary filled), "编辑",
"完成" (both ghost). Subtle 2s glow ring pulses around this card.

2. AI 今日决策 section. Header row: H2 "AI 今日决策" (Satoshi 15px) with
a mono "4 / 4" completeness pill on the right. Four decision cards in
this exact order, each on bg #111a2b, border 1px rgba(100,210,255,0.08),
radius 8px, padding 14px 16px:
   - 工作与专注: title "上午处理深工作，下午进入协作时段", action
     "上午 9:30–11:00 进入 90 分钟深工作", 依据 line prefixed with
     a cyan filled diamond: "依据 · 睡眠 6h42m 一般，日程上午 2 个空
     窗", confidence pill "置信度 高" in primary color, data 完整度
     "数据 3/4" mono dim. Actions row: "加入今日目标"(primary),
     "加入日程"(secondary), "忽略"(ghost).
   - 训练与恢复: title "今天做 30 分钟低强度 Zone 2", action
     "傍晚 6 点前完成 Zone 2 骑行 30 分钟", 依据 "依据 · HRV 一般，
     昨日训练负荷偏高", 置信度 "中", 数据 "4/4".
   - 饮食与代谢营养: title "午餐补足蔬菜与蛋白", action "午餐 200g
     蔬菜 + 40g 蛋白", 依据 "依据 · 昨日蔬菜摄入偏低，无社交饮酒计
     划", 置信度 "中", 数据 "3/4".
   - 睡眠与晚间关机: title "22:30 关闭工作屏", action "今晚 22:30 关
     机，目标 23:15 入睡", 依据 "依据 · 明天 8:30 有会议，咖啡因窗
     口需在 15:00 前", 置信度 "高", 数据 "4/4".

3. 知识简报 section. Three list rows on bg #0d1420, each with a mono
timestamp on the left, title, one-line why-now, and a "依据 · 与目标 Q3
AI 平台上线相关" chip. Section footer: "打开 Knowledge" muted link.

Right column (1fr):

4. 建议依据 panel: title "今天用到的信号". Bullet list rendered as chips
grouped in a 2-column mini-grid with mono labels: 睡眠 6h42m (yellow chip),
HRV 一般 (primary chip), RHR 正常 (primary chip), 活动 上午空 (muted),
天气 26°C 多云 (blue chip), 知识匹配 3 条 (accent). Below: a dim line
"上次成功生成 · 07:12".

5. 今日日程摘要 panel: three mono metric rows — 事件 4, 可用专注 3.5h,
主要冲突 "13:00 双会议". A single "打开 Workspace" text link at the
bottom right in cyan.

6. 今日反馈 panel: four square buttons in a row — 有帮助 / 无帮助 / 已
执行 / 跳过. Small mono line "上次反馈 · 昨天 22:41".

No decorative gradients anywhere. No purple. No wellness emoji. No
celebratory animation. Only the alive-dot on the sticky header uses the
2s cyan pulse.
```

## (a-mobile) `/today` command center — MOBILE 390×844

```
{{PREAMBLE}}

Screen: OSBORN PA 今日简报 (`/today`) mobile, single column.

Sticky top bar 52px: OSBORN lockup left, radar icon top-right, settings
icon. Below the header a mono date line "2026年7月12日 星期日" and a
small alive-dot label "AI 决策就绪".

Single column, same fixed order as desktop:
1. 今日一件事 focus card with .hud-corners, full width, 16px side gutter.
2. AI 今日决策 — the four decision cards stack vertically. Each card keeps
   category chip, title, action, 依据 line, confidence pill, mono
   data-completeness ratio, and the three action buttons wrapped to two
   rows (加入今日目标 full-width primary on the first row; 加入日程 /
   忽略 side-by-side ghost buttons on the second row).
3. 知识简报 — three list rows, dense.
4. 建议依据 — chips reflow to two columns.
5. 今日日程摘要 — three mono rows.
6. 今日反馈 — four-button strip.

Bottom nav is the existing BottomNav (Workspace / Today / Knowledge /
Calendar / Goal). Radar entry stays in the top-right icon slot, never
inside BottomNav.

No time-of-day theming. No sheet drawers that hide sections. Font sizes
step down by 1px vs desktop; padding step is 12px 14px per card.
```

## (b) `/today/health` overview — DESKTOP

```
{{PREAMBLE}}

Screen: Life Horizon 健康工作区 (`/today/health?section=overview`) desktop.

Global header identical to /today. Below it: a page bar with a "← 返回
Today" link left, H1 "Life Horizon 健康工作区" center-left, a small lock
icon + mono label "本地存储 · 未上传原始数据" on the right.

Persistent 220px left rail with six vertical tabs, fixed order and mono
label style: 总览 (selected, primary underline), Life Reason, Signals,
Nutrition, Protocols, Review.

Main column: 总览 view. Top card is a hero summary block on bg #0d1420
with .hud-corners. It shows four mono metric tiles side-by-side, no
graphs: 睡眠 6h42m (yellow dot), HRV 一般 (primary dot), RHR 58 bpm
(primary dot), 活动 中等 (primary dot). Under each metric, a one-line
"依据摘要" showing which protocol will trigger if the trend continues.

Below the hero: two side-by-side cards.
- Left card "今日推荐协议" lists 短睡眠恢复 / 训练降负荷 with a "查看协
  议" ghost button per row.
- Right card "本周回顾" shows mono rows: 睡眠中位数, HRV 中位数, 训练
  次数, 与建议一致率, each with a small trend arrow (no line chart).

Bottom strip: "上次同步 · 2026-07-12 07:10 · 数据源 HealthKit（本地）"
in mono dim text.
```

## (b-mobile) `/today/health` overview — MOBILE

```
{{PREAMBLE}}

Screen: Life Horizon 健康工作区 (`/today/health`) mobile overview.

Top bar 52px with "← 返回 Today" left, page title center, lock icon right.
Directly below, a horizontal chip-scroll strip with the six tabs in fixed
order (总览 selected, primary underline). Under it, four mono metric
tiles in a 2×2 grid. Each tile shows metric, value, status word (短 /
一般 / 充足 / 正常), and a small 依据摘要 line.

Then two stacked cards: 今日推荐协议 and 本周回顾, matching desktop
structure but full-width.

BottomNav preserved. No graphs. No swipeable carousels.
```

## (c) Life Reason view — DESKTOP

```
{{PREAMBLE}}

Screen: `/today/health?section=reason` desktop.

Left rail unchanged, Life Reason tab active. Main content is a single
form-style card on bg #0d1420 with the following fields grouped by
subheading. All labels use mono uppercase style.

起床锚点: time input 06:30, weekday/weekend toggle.
睡眠窗口: two inputs 目标入睡 23:15 and 目标起床 06:30.
训练基线: dropdown "Zone 2 骑行 · 每周 3 次" plus a "调整" ghost button.
营养规则: three checkboxes 高蔬菜 / 低精制碳水 / 低糖 with a text
input for "限制窗口" 09:00–19:00.
工作与专注: two mono fields "深工作时段 09:30–11:00" and "回复窗口
14:30–16:00".

Right side sticky panel "为什么保存这些": a bulleted list explaining that
these values become the invariants used by 今日决策 and 情境协议. Save
button primary, cancel ghost, plus a small line "本地存储 · 未同步至云端".
```

## (d) Signals view — DESKTOP

```
{{PREAMBLE}}

Screen: `/today/health?section=signals` desktop.

Signals tab active. Main content is a two-column layout.

Left column: four signal cards in fixed order Sleep / HRV / RHR / Activity.
Each card shows the mono value (large), the bucket label (短 / 一般 /
充足), a 7-day mini sparkline rendered as evenly-spaced bars in primary
color (not a smooth wellness curve), and a "依据摘要" one-liner tying the
signal to a decision category. No exact millisecond or per-beat detail.

Right column: 数据源列表 card — HealthKit (本地), Apple Watch (本地),
Weather API (只读位置摘要), Delicouch 反馈. Each row includes a status
alive-dot and a mono timestamp. Below it, a card "允许上传的摘要级字段"
explicitly listing the whitelist: 睡眠桶 / HRV 桶 / RHR 桶 / 活动桶 /
天气摘要, with a mono note "禁止上传 · rawSamples / 精确位置 / 空腹血糖 /
HbA1c / LDL-C".
```

## (e) Nutrition view — DESKTOP

```
{{PREAMBLE}}

Screen: `/today/health?section=nutrition` desktop.

Nutrition tab active. Two stacked cards.

Card 1 "今日进餐记录": six meal rows (早 / 加餐 / 午 / 加餐 / 晚 / 晚
加餐), each with time, quick-log chips (蔬菜 / 蛋白 / 水 / 盐 / 乳制品 /
抗性淀粉), one mono field for 摄入估算 and a note field. No calorie ring,
no macro donut.

Card 2 "规则一致度": mono rows showing 蔬菜达标 / 蛋白达标 / 盐控制 /
水量 / 晚餐时间, each with a green / yellow / red dot and text label
(达标 / 偏差 / 不足). A one-liner "依据 · 与训练降负荷协议一致".

Right sticky note: "本页面数据仅本地存储；提交至云端时只上传桶级达标状
态，不上传食物明细。"
```

## (f) Protocols view — DESKTOP

```
{{PREAMBLE}}

Screen: `/today/health?section=protocols` desktop.

Protocols tab active. A table-like list of situational protocols in fixed
order: 睡眠不足 / 雨天 / 代谢漂移 / 高压力 / 社交饮酒 / 错过训练 / 低
能量.

Each row shows: 协议名称, 触发条件 (mono), 建议动作 (short verb-first
sentence), 影响的决策类别 chips, and a "查看规则" ghost button. When
a protocol is currently active for today, its row has a primary left
border (3px) and a mono "TODAY" tag.

Header row includes "新建协议" primary button (right side).
```

## (g) Review view — DESKTOP

```
{{PREAMBLE}}

Screen: `/today/health?section=review` desktop.

Review tab active. Main content is the Delicouch recursive review.

Top: date range picker (mono), 上一周 / 本周 / 上个月 tabs.

Body: three sections.
1. "建议 vs 行为 vs 结果": a table with columns 建议 / 是否执行 /
   结果标签 / 后续 (加入协议 / 忽略). No progress bar animations.
2. "反馈趋势": mono aggregate rows — 有帮助 62%, 无帮助 14%, 已执行 74%,
   跳过 12%. Right side small bar strip (static, not animated).
3. "学习结果": editable list of derived weights, each with a "重置" ghost
   button and a caution line "学习结果始终可见、可重置".
```

## (h) `/strategic-radar` list — DESKTOP

```
{{PREAMBLE}}

Screen: 战略雷达 (`/strategic-radar`) desktop list.

Global header with radar icon aria-current. Below, a page bar showing
H1 战略雷达, a mono "刷新时间 · 07:12", a filter chip strip 高影响 (default
selected) / 需验证 / 观察中, a relation filter row 关联目标 / 关联项目 /
关联投资, a "添加信号" primary filled button.

Body layout: 260px left filter rail (集群、时间窗、关联对象、置信度阈值)
plus a fluid main column.

Main column shows 6 signal cards stacked vertically. Each card has:
- Status badge left: 高影响 (primary bg), 需验证 (yellow bg), or 观察中
  (muted bg). Include text, not color-only.
- Title in Satoshi 16px.
- One-line 依据 摘要 with the diamond prefix.
- Confidence pill "置信度 中" in mono.
- Relation chips: 关联目标 · Q3 AI 平台上线, 关联项目 · Life Horizon,
  关联投资 · 半导体设备 ETF.
- Right side action column: 查看详情 primary text button, 记录决策 ghost.

Colors: card bg #111a2b, hover bg #1c2b42, borders as spec. No gradients.
```

## (h-mobile) `/strategic-radar` list — MOBILE

```
{{PREAMBLE}}

Screen: 战略雷达 mobile list.

Top bar 52px with H1 战略雷达, radar icon aria-current, settings icon.
Filter chip strip horizontally scrollable directly under header (statuses
first, then relations). "添加信号" as a floating action button pinned at
bottom-right above BottomNav.

Signal cards full-width, one column, dense typography. Bottom nav present.
```

## (i) `/strategic-radar` detail — DESKTOP

```
{{PREAMBLE}}

Screen: 战略雷达 详情 desktop.

Layout: 260px left rail (list still visible with the current card
highlighted using a primary left border) and a fluid detail column that
slides in from the right at min 480px width.

Detail column header: status badge, H1 signal title, mono "更新时间 ·
2026-07-11 22:18", confidence pill.

Body sections in fixed order:
1. 影响路径 — a graph rendered as three linked cards (信号 → 中间机制 →
   受影响对象) with cyan hairline connectors, not a bezier vector.
2. 支持证据 — three source cards with title, mono publish date, one-line
   summary, and an external link icon.
3. 反对证据 — one or two counterpoints, presented identically but with a
   yellow left border.
4. 决策历史 — vertical timeline (mono timestamps + decision label
   观察 / 验证 / 行动 / 忽略 + author).
5. 建议动作 — three actions with a 加入目标 / 加入日程 / 记录决策 button
   each; a note "AI 未修改任何目标或日程；确认后方生效".

Sticky bottom action bar (glass background) shows the three action buttons
mirrored for quick access.
```

## (j) Suggestion → confirm dialog + success + undo — DESKTOP

```
{{PREAMBLE}}

Screen: Suggestion confirm dialog with success + undo states, desktop.
Render three panels side by side to show the three states in one Stitch
frame (all inside a soft cyan bezel labeled "state a/b/c"):

Panel A — Confirmation modal:
Centered dialog, bg #162236, border 1px rgba(100,210,255,0.20), radius
12px, max-width 440px, backdrop rgba(8,12,18,0.6) blur 12px.
Header: "加入日程？"
Body: decision summary block on bg #0d1420 — category chip 训练与恢复,
title "傍晚 Zone 2 骑行 30 分钟", 依据 line, evidence chips (HRV, 训练
负荷).
Editable target field: date/time picker set to 18:00 with a mono duration
"30 分钟".
Actions: "加入日程" primary filled, "取消" ghost. Small dim mono line
"确认后写入本地日历并同步 PA Cloud（摘要级）".

Panel B — Success state:
Same dialog with fade-out (opacity 0.6) and a bottom toast (glass bg,
border-glow border) containing text "已加入日程 · 18:00 Zone 2 骑行 30
分钟" with a mono 10s countdown chip on the right and an "撤销" ghost
button.

Panel C — Undo executed:
Toast text updates to "已撤销 · 未创建日程条目"; primary background of the
undo button dims. No confetti, no checkmark animation over 200ms.
```

## (j-mobile) Suggestion → confirm dialog + success + undo — MOBILE

```
{{PREAMBLE}}

Mobile version of the confirm/success/undo triptych. Render three phones
side-by-side, each 390×844.

Phone A: full-height bottom sheet (radius top corners 12px, bg #162236,
grabber bar) sliding up from the bottom. Same content order as desktop
Panel A. Confirm button spans full width; cancel is a small text button
above the sheet handle.

Phone B: sheet dismisses; toast bar appears above BottomNav with the
countdown and 撤销 button.

Phone C: toast updates to "已撤销". No sound / haptics feedback shown.
```

## (k) Limited-data / empty state of `/today` — DESKTOP

```
{{PREAMBLE}}

Screen: `/today` desktop, limited-data state.

Same section order as (a). Change these:
- Focus card body switches to the empty state: illustration slot is
  replaced by a mono paragraph "尚未设置今日目标，去 Workspace 选择一个
  焦点", and a single primary button "打开 Workspace".
- AI 今日决策 header shows a yellow inline banner directly under the H2:
  "依据有限：健康数据缺失，建议来自目标与日程". Yellow left border, no
  full-width fill.
- The four decision cards render with a yellow "依据 · 数据 1/4" chip
  next to confidence, and evidence lines start with "依据（有限）".
- 建议依据 panel lists missing signals in yellow chips (HRV 缺失, 睡眠桶
  缺失) and present signals in primary.
- 知识简报 still renders as a fallback if targets are set; otherwise the
  section shows "暂无关联的知识；先在 Workspace 明确目标" with a text
  link.
```

## (l) Error + retry state of `/today` — DESKTOP

```
{{PREAMBLE}}

Screen: `/today` desktop, error + retry state.

Same section order as (a). Change these:
- Under the global header a full-width banner (bg #0d1420, red left border
  3px) reads: "简报生成失败，展示上次成功结果（07:12），点此重试". A
  "重试" ghost button sits on the right, and a mono link "查看错误详情"
  below it.
- All decision cards render the previous successful decisions with a
  small dim mono tag "缓存 · 07:12" in their top-right corner. Actions
  are disabled with reduced opacity and a tooltip "重试后可用".
- 建议依据 panel shows the last successful signal snapshot but the mono
  timestamp at the bottom is styled red-orange, not dim.
- 今日反馈 panel is disabled with a small line "简报重试后可反馈".

No spinner covers the page. Content remains legible so users retain
context. No modal blocks the surface.
```

---

## Generation order and screen_id capture

1. (a) desktop → (a-mobile)
2. (b) desktop → (b-mobile)
3. (c), (d), (e), (f), (g) desktop
4. (h) desktop → (h-mobile)
5. (i) desktop
6. (j) desktop → (j-mobile)
7. (k) desktop
8. (l) desktop

After each `generate_screen_from_text` call, record `projects/{project}/
screens/{screen}` into `screens.json`. If a call times out, poll
`get_screen` every 30s up to 10 times. On hard quota / rate limit, stop,
update `screens.json` with `status: "pending_quota"` for remaining
screens, and commit progress.
