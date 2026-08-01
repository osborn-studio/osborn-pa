-- Migration: 0010 — Goal card labels
-- Status:    NOT YET APPLIED. Additive only; safe to run after 0009.
-- Purpose:
--   Add a lightweight Trello-style single label to canonical goal cards.
--   The UI stores a display name and a CSS color while preserving the old
--   `color` wire-field as a compatibility alias.

begin;

alter table goals add column if not exists label_name text;
alter table goals add column if not exists label_color text;

create index if not exists idx_goals_label_name on goals (label_name);

commit;
