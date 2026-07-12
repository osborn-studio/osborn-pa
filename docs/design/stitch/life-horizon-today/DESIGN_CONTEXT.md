# Life Horizon `/today` Design Context

**Source of truth for Tasks 9, 10, 12.** Extracted from `apps/web/app/globals.css`,
`apps/web/components/lib.js`, and `docs/superpowers/specs/2026-07-12-today-life-horizon-strategic-radar-design.md`
(sections 4, 5, 6, 11). Every rule below is what production code must honor.
Stitch prompts (`STITCH_PROMPT.md`) inline these same values so any generated
screens land on the same tokens.

## Stitch replay 2026-07-12

Stitch auth was restored (`gcloud auth application-default set-quota-project` +
`gcloud services enable stitch.googleapis.com`) and all 16 prompts from
`STITCH_PROMPT.md` were replayed verbatim against the Stitch API on
2026-07-12.

- **Stitch project id:** `5165247251195777378` (title: "OSBORN PA Life Horizon Today").
- **Design system asset:** `assets/95f05751748b4b4499cebc34dddb961e`
  ("Technical HUD Assistant") — auto-synthesized by Stitch from the first
  generation call and reused across the remaining 15 screens so the palette,
  typography (Plus Jakarta Sans / JetBrains Mono), 4/8/12 radii, and dark
  surface stack stay consistent.
- **Screens generated:** 16 / 16. Per-screen ids live in `screens.json`.
- **Model:** `GEMINI_3_1_PRO` for every screen.

If a downstream task needs to iterate on a screen, replay only the affected
prompt and update its `screenId` in `screens.json`. Do not regenerate the
design system asset; edits on top of the existing asset preserve the palette
alignment between screens.

## 1. Design language

OSBORN PA JARVIS — a HUD-inspired dark cockpit for a personal AI system.
Feels quiet, high-signal, engineering-first. Not wellness. Not gamified.
Not consumer productivity. No purple, no violet, no soft gradients, no
achievement badges, no confetti, no cutesy illustrations.

Voice: Chinese first, 严谨、克制、可解释. Copy admits data limitations
and always attributes AI output to evidence.

## 2. Design tokens (verbatim from `apps/web/app/globals.css`)

Every generated surface must use these CSS variables (or their literal hex
values). No new palette colors.

### 2.1 Background stack — layered depth, top → bottom of z-plane

| Token         | Value                | Use                                              |
|---------------|----------------------|--------------------------------------------------|
| `--bg-0`      | `#080c12`            | Root page background                             |
| `--bg-1`      | `#0d1420`            | Section wells (large split-panel)                |
| `--bg-2`      | `#111a2b`            | Card / decision card body                        |
| `--bg-3`      | `#162236`            | Elevated card / dropdown / dialog                |
| `--bg-4`      | `#1c2b42`            | Hover / pressed / selected surface               |
| `--glass`     | `rgba(13,20,32,0.85)`| Sticky nav, header bars, dialogs (`backdrop-filter: blur(12px)`) |

### 2.2 Borders — cyan hairlines only

| Token           | Value                        | Use                                     |
|-----------------|------------------------------|-----------------------------------------|
| `--border`      | `rgba(100,210,255,0.08)`     | Default 1px hairline                    |
| `--border-glow` | `rgba(100,210,255,0.20)`     | Hover / focus / active section border   |

Corner accents use the `.hud-corners` pattern from `globals.css` lines 78–94:
14×14 half-brackets at top-left and bottom-right, `rgba(78,205,196,0.25)`.
Apply to primary card of each section (Today 今日一件事, Health overview card,
Radar detail hero) — do not apply to every card.

### 2.3 Text

| Token         | Value       | Use                                    |
|---------------|-------------|----------------------------------------|
| `--text`      | `#e0e6ed`   | Body copy, primary headings            |
| `--text-muted`| `#7a8899`   | Secondary copy, labels, meta           |
| `--text-dim`  | `#4a5568`   | Timestamps, mono metadata, disabled    |

### 2.4 Accents — semantic only, never decorative

| Token           | Value                       | Use                                        |
|-----------------|-----------------------------|--------------------------------------------|
| `--primary`     | `#4ecdc4` (cyan-teal)       | Interactive default, focus ring, alive dot |
| `--primary-glow`| `rgba(78,205,196,0.15)`     | Chip background, subtle button fill        |
| `--primary-bright`| `#7eeee5`                 | Pressed / active accent                    |
| `--accent`      | `#e8a87c` (warm sand)       | AI-generated highlight, focus focus item   |
| `--accent-dim`  | `rgba(232,168,124,0.15)`    | AI chip background                         |
| `--green`       | `#4ade80`                   | Success, "已执行", alive dot               |
| `--yellow`      | `#fbbf24`                   | "需验证", low-confidence, caution          |
| `--red`         | `#f87171`                   | Error, retry required, refused writes      |
| `--blue`        | `#60a5fa`                   | Informational, external references         |

**Gradient policy:** the only gradient permitted is the ambient background
scan (`jarvis-scan` keyframes in `globals.css`) or a diagonal 3° cyan-to-transparent
wash at ≤6% opacity behind large hero blocks. **No purple, no pink, no
multi-hue gradients, no `linear-gradient(135deg, #667eea, #764ba2)` type
consumer palettes.**

### 2.5 Radii, typography, spacing

| Token          | Value              | Use                                    |
|----------------|--------------------|----------------------------------------|
| `--radius-sm`  | `4px`              | Focus ring, chips                      |
| `--radius-md`  | `8px`              | Buttons, inputs, cards, dropdowns      |
| `--radius-lg`  | `12px` (10px ≤600px)| Section wells, dialogs                |
| `--font-display`| `'Satoshi', 'Noto Sans SC', sans-serif` | Headings, focus title    |
| `--font-body`  | `'Plus Jakarta Sans', 'Noto Sans SC', sans-serif` | Body copy    |
| `--font-mono`  | `'JetBrains Mono', monospace` | Timestamps, labels, meta, IDs |

Spacing scale (from `S` style objects in `components/lib.js`): 2, 5, 6, 8,
10, 12, 16, 18, 40 (px). Do not introduce new steps. Card padding `6px 7px`
for dense list items, `12px 16px` for section wells, `18px 16px 10px` for
header rows.

### 2.6 Motion

Three keyframes are already defined and must be the only motion vocabulary:

- `jarvis-pulse` (2s ease-in-out infinite) — the "alive" status dot only.
- `jarvis-breathe` (glow ring pulse) — reserved for the current-focus card
  and the AI 决策生成中 state.
- `jarvis-scan` — ambient background texture, disabled with
  `prefers-reduced-motion: reduce`.

No entrance animations on cards. No parallax. No spring/bounce. Fades ≤150ms.

### 2.7 Focus

`:focus-visible { outline: 1.5px solid var(--primary); outline-offset: 2px; }`.
This is mandatory. Every interactive element (button, anchor, tab, chip,
suggestion accept/deny action) must show this ring.

## 3. Layout system

### 3.1 Desktop `1440 × 1000`

- Global header row: 56–64px, sticky, `--glass` background, hairline
  `--border` bottom. Left: OSBORN PA lockup + surface title. Right:
  `AppHeaderNav` (Home / Today / Strategic Radar / Search / Settings — icons
  from `components/lib.js` `I.*`). Radar icon = `I.Radar` (defined lib.js:98–102).
- Page grid: 24px outer gutter, 16–24px column gap.
- `/today` uses `2fr 1fr` two-column grid. Left (primary) column holds the
  fixed stack; right (secondary) column holds evidence, 日程摘要, 反馈.
- `/today/health` uses a persistent 220px left rail (six-tab vertical
  navigation) + fluid main.
- `/strategic-radar` list uses 260px filter rail + card list; detail slides
  in from right at 480px min-width.
- Max content width: 1200px. Center-align above 1440.

### 3.2 Mobile `390 × 844`

- Global header 52px sticky. Radar icon persists top-right, no hamburger.
- Bottom nav is `BottomNav` per existing rule in `globals.css` lines 148–181
  (max-width 767px only). Top-right Radar link stays.
- `/today` collapses to single column. Fixed order (see §4). No time-of-day
  branch, no drawer that hides sections.
- Health workspace tabs become a horizontal scroll strip (chip row) directly
  under the "返回 Today" affordance.
- Radar list becomes full-width cards; tapping a card pushes to a detail
  route, not a sheet.

### 3.3 Fixed section positions

Design principle #21 from spec §4.2 — modules do **not** reorder based on
time of day. Only content changes. The stable order is documented per surface
in §5 below.

## 4. Chinese product copy (canonical)

Use these exact strings; do not synonymize. Any Stitch prompt or generated
screen that renders alternate strings must be re-generated.

| Location                              | Canonical copy                                         |
|---------------------------------------|--------------------------------------------------------|
| `/today` H1                           | 今日简报                                               |
| Focus card                            | 今日一件事                                             |
| Focus empty state                     | 尚未设置今日目标，去 Workspace 选择一个焦点             |
| Decisions section H2                  | AI 今日决策                                            |
| Decision categories (four, fixed)     | 工作与专注 / 训练与恢复 / 饮食与代谢营养 / 睡眠与晚间关机 |
| Evidence line label                   | 依据                                                   |
| Confidence label                      | 置信度                                                 |
| Data-completeness label               | 数据完整度                                             |
| Actions on decision cards             | 加入今日目标 / 加入日程 / 已执行 / 忽略                 |
| Knowledge section H2                  | 知识简报                                               |
| Schedule summary H2                   | 今日日程摘要                                           |
| Schedule link                         | 打开 Workspace                                         |
| Feedback prompt                       | 今日反馈                                               |
| Feedback options                      | 有帮助 / 无帮助 / 已执行 / 跳过                        |
| Limited-data banner                   | 依据有限：健康数据缺失，建议来自目标与日程              |
| Retry banner                          | 简报生成失败，展示上次成功结果（{{time}}），点此重试   |
| Undo toast                            | 已加入日程，10 秒内可撤销                              |
| Section return link                   | 返回 Today                                             |
| Health H1                             | Life Horizon 健康工作区                                |
| Health tabs                           | 总览 / Life Reason / Signals / Nutrition / Protocols / Review |
| Radar H1                              | 战略雷达                                               |
| Radar statuses                        | 高影响 / 需验证 / 观察中                               |
| Radar relations                       | 关联目标 / 关联项目 / 关联投资                         |
| Radar detail sections                 | 影响路径 / 支持证据 / 反对证据 / 决策历史 / 建议动作   |

Numbers and times use `--font-mono`. Verbs stay in short imperative form
("加入", "撤销", "打开"). No emojis. No "!". No "Let's". No "太棒了".

## 5. Fixed section order per surface

### 5.1 `/today` (desktop)

Left column (primary), top → bottom:
1. 今日一件事 — focus card with `.hud-corners`.
2. AI 今日决策 — four decision cards, fixed category order per §4.
3. 知识简报 — up to three recommended items with 依据 badges.

Right column (secondary):
4. 建议依据 — evidence preview: which signals contributed today.
5. 今日日程摘要 — event count, focus window, top conflict, link.
6. 今日反馈 — four-button strip + last submission timestamp.

Mobile: same order, single column.

### 5.2 `/today/health`

Persistent tab rail (left desktop / horizontal scroll mobile):
总览 → Life Reason → Signals → Nutrition → Protocols → Review.

Header always shows 返回 Today, current tab name, last-updated timestamp
(mono), and a lock icon indicating local-only storage for sensitive fields.

Each view has one primary card and one secondary strip only; no dashboard
sprawl. Signals view surfaces four core signals (Sleep, HRV, RHR, Activity)
in fixed order with `--font-mono` values.

### 5.3 `/strategic-radar`

List view:
- Top strip: H1 战略雷达, 添加信号 button (`--primary` filled), filter chips
  (高影响 / 需验证 / 观察中), relation filter (目标 / 项目 / 投资), last
  refresh timestamp (mono).
- Card list: status badge, title, one-line 依据 summary, confidence pill,
  relation chips, primary CTA "查看详情".

Detail view: title bar, status/confidence header, then fixed order:
影响路径 → 支持证据 → 反对证据 → 决策历史 → 建议动作. Bottom sticky action
bar: 加入目标 / 加入日程 / 记录决策.

## 6. Component contracts (must match production interfaces)

### 6.1 `DecisionCard`

Props: `{ decision, onAddGoal, onAddSchedule, onFeedback, busyAction }`.
Body must render, in order:
1. Category chip (`--primary-glow` bg, `--primary` text, mono uppercase).
2. Title (`--font-display`, 15px, `--text`).
3. Action sentence (`--font-body`, 13.5px, `--text`).
4. `依据` line prefixed with `I.Diamond` (10×10 filled) then evidence text
   (`--text-muted`, 12px).
5. Confidence pill + data-completeness ratio (mono, `--text-dim`).
6. Action row: 加入今日目标 (primary), 加入日程 (secondary), 已执行 / 忽略
   (ghost).

When `busyAction === decision.id`, action row goes into `jarvis-breathe`
state; success/undo state overlays a 10s countdown toast.

### 6.2 `TodayEvidencePanel`

Reads from the decision output. Shows: contributing signals list, missing
signals list (rendered in `--yellow`), knowledge match count, weather one-liner,
last successful generation timestamp. Never shows raw HRV or sleep numeric
detail — only bucketed labels (短 / 一般 / 充足) sourced from `toCloudSummary`.

### 6.3 `AppHeaderNav`

Already implemented in `apps/web/components/AppHeaderNav.jsx` (Task 2).
Anchors: `/today` (aria-label="今日简报"), `/strategic-radar` (aria-label
="战略雷达"). No `/morning` entry. Uses `I.Radar` icon. `aria-current="page"`
on the active surface. Focus ring per §2.7.

### 6.4 Dialog: suggestion → confirm

Modal centered, `--bg-3` surface, `--border-glow` border, max-width 440px.
Structure: title ("加入日程？" or "加入今日目标？"), decision summary block,
evidence recap, editable target field (date or goal column), confirm button
(`--primary`), cancel (ghost). On success, dialog fades and undo toast
appears at bottom-center.

## 7. State coverage

Each surface must render these states in generation:
- **Loaded/happy path** — realistic Chinese content, four decisions, three
  knowledge items, four signals.
- **Limited data** — decisions still present but tagged 依据有限.
- **Error/retry** — inline banner keeps last-success view, does not blank
  the page.
- **Empty focus** — 尚未设置今日目标 CTA to Workspace.
- **Success + undo** — confirm dialog success state with countdown toast.

## 8. Accessibility

- WCAG AA minimum. Body/background contrast on `--text` over `--bg-2` and
  over `--bg-0` verified: `#e0e6ed` on `#111a2b` ≈ 12.4:1, on `#080c12`
  ≈ 15.1:1. Muted text `#7a8899` on `#0d1420` ≈ 5.4:1 (AA passes for normal
  text). `--text-dim` `#4a5568` is metadata-only (≥14px, non-essential).
- Focus ring §2.7 mandatory.
- No color-only signaling: 状态 badges include text (高影响 / 需验证 /
  观察中); confidence combines pill color with mono percentage.
- All icon buttons carry `aria-label` and `title`.
- Bottom nav on mobile respects `env(safe-area-inset-bottom)` per existing
  `globals.css`.

## 9. Non-goals in visual language

- No purple/violet/pink gradients.
- No soft-life wellness illustrations (no leaves, hearts, sleeping moon).
- No streaks / badges / rings / celebration animations.
- No time-of-day background theme switching.
- No calendar micro-view on `/today`; a summary line only.
- No decorative gradients on decision cards. Cards stay `--bg-2` flat.
- No purple, again. This deserves two lines.

## 10. Mapping to Tasks 9, 10, 12

| Task | This file drives                                                             |
|------|------------------------------------------------------------------------------|
| 9    | §3.1, §4, §5.1, §6.1, §6.2, §7 — Today command center DOM order & tokens.   |
| 10   | §3.1, §4, §5.2 — Six health tabs, fixed nav, local-only lock indicator.     |
| 12   | §3.1, §4, §5.3 — Radar list + detail order, status/relation vocabulary.     |

Any component or route that ships a different palette, motion, copy, or
section order must reference and update this file first.

## 11. Stitch-derived notes (from 2026-07-12 replay)

Design decisions revealed by the auto-synthesized Stitch design system
(`Technical HUD Assistant`, asset `95f05751748b4b4499cebc34dddb961e`). These
are non-conflicting refinements to §2–§3 above and Tasks 9/10/12 should
follow them.

- **Baseline grid: 4px.** Every padding, gap, and margin is a multiple of
  4. This is stricter than the `S` scale in `components/lib.js` (which
  includes 5, 6, 10, 18). New components on `/today`, `/today/health`, and
  `/strategic-radar` should snap to 4/8/12/16/24/32.
- **Column grids:** desktop 12-col with 16px gutters, tablet 8-col with
  24px gutters, mobile 4-col with 16px gutters. Sidebars (Health left rail,
  Radar filter rail) use fixed widths, not fluid columns — codify as
  `--rail-lg: 260px` (Radar) and `--rail-md: 220px` (Health).
- **Base radius: 4px** for chips, inputs, checkboxes; 8px for cards; 12px
  for section wells and dialogs. Stitch settled on `ROUND_FOUR` as the
  system default — reserve larger radii for containers only.
- **Display font substitution:** Stitch's font enum lacks `Satoshi`, so
  the synthesized system uses `Plus Jakarta Sans` for both display and
  body. Production code must keep the `Satoshi, 'Noto Sans SC'` stack
  from §2.5 (Satoshi loads via `@font-face`), but the fallback order
  guarantees parity when Satoshi is unavailable.
- **Typography token names to adopt:** `data-label` (JetBrains Mono, 12/16,
  weight 500, +0.05em letter-spacing) and `data-mono` (JetBrains Mono,
  14/20, weight 400). Use `data-label` for uppercase mono labels
  (category chips, section headers) and `data-mono` for inline
  values (timestamps, ratios, IDs).
- **Layered surfaces map cleanly onto §2.1:** Stitch's synthesized
  `surface-container-lowest` → `#0a0e14` sits just below `--bg-0`; keep
  `--bg-0` as the sole root and do not introduce the additional Material
  container tokens Stitch emitted (they are unused in production).
- **AI accent = `#e8a87c`.** Stitch mapped this to `on-secondary-container`
  and reserves it exclusively for AI highlights. Confirms §2.4: no other
  UI element (link, focus, error) may use the warm sand color.
