// app/today/page.js — 2026-07-12 Task 9. `/today` is the stable AI 今日简报
// command center: focus → decisions → knowledge → evidence → schedule
// summary → feedback in a fixed DOM order. The old Phase 2 TodayView / the
// EnergyBudget dot row / the pickFocusThree heuristics are retired per CTO
// Amendment #3 — TodayCommandCenter is the single source of truth.

import TodayCommandCenter from '../../components/today/TodayCommandCenter';

export const metadata = {
  title: '今日简报 · OSBORN PA',
};

export default function TodayPage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <TodayCommandCenter />
    </div>
  );
}
