// components/review/logic.js — Review 周报的纯逻辑（blueprint v2 §7
// Review 行：日/周复盘 + 时间花费分析）。独立文件以便 vitest 直测
// （同 today/logic.js 的原因）。周以周一为界，与 components/lib.js 的
// getWeekDays 一致；user_settings.week_start 的个性化随 Phase 2 后续接入。

import { isEnergyValue } from "../../lib/data-domains.js";

import { localDateISO, localWeekday, addDaysToISODate } from '../../lib/i18n/timezone.js';

/** 本周周一（tz 的今天所在周）。weekOffset=-1 为上周。 */
export function weekStartISO(tz, weekOffset = 0, now = new Date()) {
  const today = localDateISO(tz, now);
  const dow = localWeekday(tz, now); // 0=Sun..6=Sat
  return addDaysToISODate(today, -((dow + 6) % 7) + weekOffset * 7);
}

/** 周一起的 7 天 ISO 日期。 */
export function weekDaysISO(weekStart) {
  return Array.from({ length: 7 }, (_, i) => addDaysToISODate(weekStart, i));
}

/**
 * energy_entries 行 → { kind: { dateISO: value } }。
 * 同 (date, kind) 多个 slot 时取当日均值（四舍五入），趋势图只关心天粒度。
 */
export function buildEnergyMatrix(entries) {
  const acc = {}; // kind → date → { sum, n }
  for (const e of entries || []) {
    if (!e?.kind || !e?.date || !isEnergyValue(e.value)) continue;
    acc[e.kind] = acc[e.kind] || {};
    const cell = (acc[e.kind][e.date] = acc[e.kind][e.date] || { sum: 0, n: 0 });
    cell.sum += e.value;
    cell.n += 1;
  }
  const out = {};
  for (const [kind, dates] of Object.entries(acc)) {
    out[kind] = {};
    for (const [date, { sum, n }] of Object.entries(dates)) {
      out[kind][date] = Math.round(sum / n);
    }
  }
  return out;
}

/** 时间花费摘要 lite：本周完成目标数 + 本周日程数。 */
export function summarizeWeek({ goals, events, weekStart }) {
  const weekEnd = addDaysToISODate(weekStart, 6);
  const inWeek = (iso) => {
    const d = String(iso || '').slice(0, 10);
    return d >= weekStart && d <= weekEnd;
  };
  return {
    goalsDone: (goals || []).filter((g) => g.done && inWeek(g.doneAt)).length,
    eventsCount: (events || []).filter((ev) => inWeek(ev.date)).length,
  };
}
