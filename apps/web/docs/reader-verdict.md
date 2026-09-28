# Reader overall score and reading verdict

Reader redesign (owner, 2026-09-28): every analyzed article shows one overall score and a reading
verdict, in the list and above the article, so the reader knows whether it deserves close reading.

- **Overall score** (`app/api/lib/brain-cloud/verdict.js`): the mean of the scored dimensions
  (each 0–3, unscored ones ignored) ÷ 3 × 100, rounded. No scored dimension → no score.
- **Verdict**: the analysis's own `conclusion` wins — `read` → 值得精读, `defer` → 可略读,
  `investigate` → 需核实. With `unknown`/none: ≥65 值得精读, 40–64 可略读, below 40 可跳过.
- Display only: the analysis, its dimensions and its validation are unchanged.

## List badges

`public.brain_machine_article_status(p_user, p_saved_ids)` (migration
`20260928130000_brain_machine_article_status.sql`, service-only, writes nothing, ≤100 ids) returns each
article's latest job state and — only when `load` would show the result (job live, the same `source` check as `load`, pins equal to
the current source) — its `conclusion` and eight dimension values. Revoked/held/failed jobs and
changed or removed sources never expose values (`stale`). No summary, claims or other result text
is returned. `knowledge-list` attaches `machine: {state, score, verdict, label}` per article on a best-effort
basis: any failure leaves the list unchanged. DB test: `scripts/test-brain-machine-status-db.mjs`.
