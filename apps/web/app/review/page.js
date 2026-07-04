// app/review/page.js — Phase 2 Review 模块路由（blueprint v2 §7）。
// 「我这一周到底把时间花哪了」的周报视图。

import ReviewView from '../../components/review/ReviewView';

export const metadata = {
  title: 'Review · OSBORN PA',
};

export default function ReviewPage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <ReviewView />
    </div>
  );
}
