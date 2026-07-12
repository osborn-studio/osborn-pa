// app/today/health/page.js — Task 10. `/today/health` is the Life Horizon
// health workspace. Six stable views (总览/Life Reason/Signals/Nutrition/
// Protocols/Review) driven by ?section= URL state, with a persistent 返回
// Today link. Sensitive profile/signal data stays on the device via
// life-horizon-store; anything sent to PA Cloud is projected through
// toCloudSummary in the shared @osborn-pa/life-horizon domain package.

import { Suspense } from 'react';
import HealthWorkspace from '../../../components/health/HealthWorkspace';

export const metadata = {
  title: 'Life Horizon 健康工作区 · OSBORN PA',
};

export default function HealthWorkspacePage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <Suspense fallback={null}>
        <HealthWorkspace />
      </Suspense>
    </div>
  );
}
