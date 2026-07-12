// app/strategic-radar/page.js — the private Strategic Radar surface.
//
// 2026-07-12 layout ruling (Fable 5): the page is the "四象限指挥台"
// (four-quadrant command center) from requirement §12.4 — a single page with
// five anchored sections (总览 / 四象限 / 待决策 / 语料与证据 / 历史) and a
// sticky section nav. The StrategicRadar container owns that IA; it fetches
// the session-gated current radar + history and mounts the OverviewBand,
// QuadrantBoard, DecisionQueue, CorpusPanel and RadarHistory.
//
// The earlier SignalWorkspace redesign (trend→goal linkage) and its
// /api/strategic-radar/signals adapter remain in the tree as an alternate
// projection, but the command center is the owner-facing entry point.
// Owner-only: every fetch is session-gated at the API layer.

import StrategicRadar from '../../components/strategic-radar/StrategicRadar';

export const metadata = {
  title: '战略盲区雷达 · OSBORN PA',
};

export default function StrategicRadarPage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <StrategicRadar />
    </div>
  );
}
