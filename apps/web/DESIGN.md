# Design System — OSBORN PA

## Product Context
- **What this is:** Personal AI assistant command center — goal management, knowledge reading, agent config editing, web clipping
- **Who it's for:** Gil Osborn (sole user), power user who thinks in Chinese but stores in English
- **Space/industry:** Personal productivity + AI agent management (peers: Linear, Amie, Raycast, Arc)
- **Project type:** Web app (Next.js), dark theme, deployed on Vercel at osbornpa.com

## Aesthetic Direction
- **Direction:** JARVIS-Inspired Command Center
- **Inspiration:** Tony Stark's JARVIS HUD — translucent panels, arc reactor glow, geometric precision, futuristic but functional. OSBORN IS the user's JARVIS.
- **Decoration level:** intentional (subtle glow effects, thin geometric borders, translucent glass panels, arc-reactor-inspired accent elements)
- **Mood:** Standing in Tony Stark's workshop at 2am. Holographic panels floating in dark space. Data streams are beautiful. The AI is alive, aware, and competent. Not flashy sci-fi — elegant engineering.
- **Key visual elements:**
  - Translucent/frosted glass panels (backdrop-filter: blur)
  - Thin cyan/teal glow lines on borders and separators
  - Subtle radial gradient glow behind key elements (arc reactor feel)
  - Geometric HUD-style decorative corners on panels
  - Data displayed with monospace typography like a heads-up display
  - Status indicators that pulse gently (alive, not static)
- **Anti-patterns:** No purple gradients. No bubbly border-radius. No AI slop. No cheap neon. The glow is restrained and purposeful, not a rave.

## Typography
- **Display/Hero:** Satoshi (700) — geometric, modern, distinctive without being trendy. Loaded from Fontshare.
- **Body:** Plus Jakarta Sans (400, 500, 600, 700) — warm, readable, pairs well with Satoshi's geometry.
- **UI/Labels:** Plus Jakarta Sans (500)
- **Data/Tables:** JetBrains Mono (400, 500) — tabular-nums, excellent for file paths and code
- **Code:** JetBrains Mono
- **Chinese fallback:** Noto Sans SC (400, 500, 700)
- **Loading:** Google Fonts for Plus Jakarta Sans, JetBrains Mono, Noto Sans SC. Fontshare for Satoshi.
- **Scale:**
  - Display: 28px / 700
  - H1: 22px / 700
  - H2: 18px / 600
  - H3: 15px / 600
  - Body: 14px / 400
  - Small: 13px / 400
  - Caption: 12px / 400
  - Micro: 11px / 500
  - Mono: 13px / 400

## Color
- **Approach:** JARVIS palette — cyan arc-reactor glow as primary, warm amber as accent (like JARVIS status displays)
- **Palette:**

| Token | Hex | Usage |
|-------|-----|-------|
| `--bg-0` | `#080c12` | Deep space background |
| `--bg-1` | `#0d1420` | Sidebar, panels (nearly black with blue tint) |
| `--bg-2` | `#111a2b` | Cards, frosted glass base |
| `--bg-3` | `#162236` | Hover states, active panels |
| `--bg-4` | `#1c2b42` | Tertiary surfaces |
| `--glass` | `rgba(13,20,32,0.85)` | Frosted glass panels (use with backdrop-filter:blur(12px)) |
| `--border` | `rgba(100,210,255,0.08)` | Default borders (faint cyan) |
| `--border-glow` | `rgba(100,210,255,0.20)` | Active/hover borders (visible cyan glow) |
| `--primary` | `#4ecdc4` | Arc reactor teal — primary actions, active states |
| `--primary-glow` | `rgba(78,205,196,0.15)` | Primary background glow |
| `--primary-bright` | `#7eeee5` | Bright highlights, active indicators |
| `--accent` | `#e8a87c` | Warm amber — CTA, important actions, warmth |
| `--accent-dim` | `rgba(232,168,124,0.15)` | Accent background |
| `--text` | `#e0e6ed` | Primary text (cool white, like HUD text) |
| `--text-muted` | `#7a8899` | Secondary text |
| `--text-dim` | `#4a5568` | Tertiary, placeholders |
| `--green` | `#4ade80` | Systems online, success |
| `--yellow` | `#fbbf24` | Caution, in-progress |
| `--red` | `#f87171` | Alert, error, critical |
| `--blue` | `#60a5fa` | Info, data streams |

- **Glow effects:**
  - `box-shadow: 0 0 20px rgba(78,205,196,0.08)` on hover for cards
  - `box-shadow: 0 0 1px rgba(78,205,196,0.3), inset 0 0 1px rgba(78,205,196,0.1)` for active panels
  - Status dots: `box-shadow: 0 0 6px currentColor` for pulsing alive feel
- **Dark mode:** This IS the dark mode. No light mode. Deep space is the canvas.

## Spacing
- **Base unit:** 8px
- **Density:** comfortable
- **Scale:** 2xs(2) xs(4) sm(8) md(16) lg(24) xl(32) 2xl(48) 3xl(64)

## Layout
- **Approach:** hybrid — sidebar nav (app shell) + grid for content areas
- **Navigation:** Left sidebar, 56px wide, icon-only with tooltip labels
  - OSBORN avatar at top (links to /portal)
  - Page icons: Home, Knowledge, Portal, Clip
  - Settings at bottom
- **Grid:** Single column for most views, 2-3 columns for card grids (auto-fill, minmax 340px)
- **Max content width:** 1000px (centered in main area)
- **Border radius:** sm:4px / md:8px / lg:12px / full:9999px (badges)

## Motion
- **Approach:** intentional-JARVIS — functional transitions + subtle alive indicators
- **Easing:** enter(ease-out) exit(ease-in) move(ease-in-out)
- **Duration:** micro(50-100ms) short(150ms) medium(250ms)
- **JARVIS-specific motion:**
  - Status dots: gentle pulse animation (`opacity 0.6 → 1.0`, 2s cycle)
  - Active panel borders: subtle glow breathe (`opacity 0.15 → 0.25`, 3s cycle)
  - Card hover: smooth border-glow transition (150ms)
  - No entrance animations. No scroll effects. No decorative spinning. The system feels alive through subtle breathing, not through motion noise.

## Component Patterns

### Buttons
- **Primary:** `--primary` bg, white text, 8px 16px padding, md radius
- **Accent:** `--accent` bg, dark text, for CTAs and write operations
- **Ghost:** transparent bg, border, muted text, for secondary actions

### Cards (HUD Panels)
- `--glass` background with `backdrop-filter: blur(12px)`, `--border` border, lg radius, 20px padding
- Hover: `--border-glow` + subtle `box-shadow: 0 0 20px rgba(78,205,196,0.08)`
- Optional: thin geometric corner accents (1px lines, 8px length, `--primary` color at 30% opacity)
- Agent cards: icon/avatar + name + description + file count + pulsing status dot

### Inputs
- `--bg-1` background, `--border` border, md radius
- Focus: `--primary` border
- Placeholder: `--text-dim`

### Badges
- Pill shape (full radius), 2px 8px padding, micro font
- Semantic: green(active/done), yellow(in-progress/warning), red(error), blue(info/translating)

### Sidebar
- Fixed left, 56px wide, `--bg-1` background
- Avatar: 36px, 10px radius, `--primary` border
- Icons: 40px touch target, md radius, `--text-dim` default, `--primary` active

## Decisions Log
| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-03-30 | Created design system | /design-consultation based on competitive research (Linear, Amie, Arc, Raycast, Notion, Obsidian) |
| 2026-03-30 | Warm teal + orange accent | Teal preserves OSBORN brand DNA. Orange differentiates from blue/purple-heavy competitors |
| 2026-03-30 | Satoshi + Plus Jakarta Sans | Geometric precision (Satoshi) + warm readability (Jakarta). Avoids overused Inter/Roboto |
| 2026-03-30 | Left sidebar nav | Universal pattern for multi-page apps. Saves vertical space vs top nav. OSBORN avatar as primary entry |
| 2026-03-30 | No purple gradients | Removed teal-to-purple gradient (AI slop signal). Clean solid colors instead |
| 2026-03-30 | No light mode | Single user product, user prefers dark. Simplifies maintenance |
| 2026-03-30 | JARVIS aesthetic | User identifies with Tony Stark / JARVIS. OSBORN avatar is his JARVIS. Arc reactor glow, translucent panels, HUD typography |
| 2026-03-30 | Frosted glass panels | `backdrop-filter:blur(12px)` on cards for JARVIS holographic feel |
| 2026-03-30 | Cyan glow borders | Thin `rgba(100,210,255,0.08→0.20)` borders, not neon. Restrained JARVIS, not cheap sci-fi |
| 2026-03-30 | Pulsing status dots | Gentle alive-breathing animation on status indicators. The system is awake. |
