// app/strategic-radar/page.js — Task 12 (plan §Task 12; design doc §6).
// Redesigned Strategic Radar landing surface. Renders the new
// SignalWorkspace, which projects the production radar snapshot via
// redesign-adapter.js and reuses the Task 11 actions endpoint for explicit
// goal/schedule conversion. Owner-only (session-gated at
// /api/strategic-radar/signals).
//
// The workspace uses useSearchParams() for URL-backed filter state; Next 14
// requires wrapping that in a Suspense boundary so the page can prerender.

import { Suspense } from 'react';
import SignalWorkspace from '../../components/strategic-radar/SignalWorkspace';

export const metadata = {
  title: '战略盲区雷达 · OSBORN PA',
};

export default function StrategicRadarPage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <Suspense fallback={<div style={{ padding: 32, color: 'var(--text-dim)' }}>加载中…</div>}>
        <SignalWorkspace />
      </Suspense>
    </div>
  );
}
