// lib/summary.js
// Pure helpers for the 每日摘要 standalone page (design doc 26).
// Lives outside app/summary/page.js so vitest can import it without
// needing JSX transform.

/**
 * Compute landscape counts from a goal list. The summary surface
 * shows ONLY these numbers — never individual goal titles
 * (see design doc 26 §2 for the rationale).
 *
 * @param {Array<{column?: string, done?: boolean, archived?: boolean}>} goals
 * @returns {{tp: number, td: number, tm: number, wk: number}}
 *   tp — today pending
 *   td — today done
 *   tm — tomorrow pending
 *   wk — this_week pending
 */
export function deriveCounts(goals) {
  if (!Array.isArray(goals)) {
    return { tp: null, td: null, tm: null, wk: null };
  }
  const active = goals.filter((g) => g && !g.archived);
  return {
    tp: active.filter((g) => g.column === 'today' && !g.done).length,
    td: active.filter((g) => g.column === 'today' && g.done).length,
    tm: active.filter((g) => g.column === 'tomorrow' && !g.done).length,
    wk: active.filter((g) => g.column === 'this_week' && !g.done).length,
  };
}
