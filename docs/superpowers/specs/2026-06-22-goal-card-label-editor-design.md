# Goal Card Label Editor Design

## Goal

Add a Trello-like single custom label to Goal Board cards and replace the cramped card menu editing flow with a larger card editor modal. The same `GoalBoard` component is reused by `/goal` and the Workbench goal section, so one implementation covers both surfaces.

## Scope

- First version supports one label per goal: `labelName` and `labelColor`.
- Existing `color` remains a compatibility alias for `labelColor`.
- Cards show a compact label chip below the title when a label exists.
- The three-dot card menu gains `编辑卡片` and `设置标签`.
- The expanded editor modal supports title, note, label name, label color, status/action shortcuts, save, and cancel.
- Visual changes stay minimal: current card density, column layout, and dark HUD styling remain.

## Data Model

- Supabase canonical `goals` gains additive columns:
  - `label_name text`
  - `label_color text`
- Wire format gains:
  - `labelName`
  - `labelColor`
  - `color`, mapped to `labelColor` for legacy card border behavior
- Notion legacy mirror gains additive `Label` rich text plus existing `Color` select.

## UI

- Card label chip is tiny, muted, and wraps under the title.
- If no label exists, the card has no label accent stripe; the column header still communicates its priority group.
- If label exists, card border uses `labelColor`.
- Large editor modal:
  - left: title textarea and note textarea
  - right: label controls and common actions
  - max radius 8px, no decorative gradients, no nested cards

## Verification

- Source-level UI tests verify menu entries, modal layout, label chip, and TideCalendar patch plumbing.
- Service tests verify canonical mapper and SDK payloads preserve label fields.
- Migration text is guarded by a schema test.
