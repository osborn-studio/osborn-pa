// app/strategic-radar/page.js — Task 9 route for the private 战略盲区雷达
// (Strategic Blindspot Radar) dashboard (design doc §5). Owner-only, reachable
// by direct URL; navigation wiring is deferred to Phase D. Shares the review
// page shell (100dvh + design tokens).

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
