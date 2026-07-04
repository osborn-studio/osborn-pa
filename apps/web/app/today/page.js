// app/today/page.js — Phase 2 Today 模块路由（blueprint v2 §7）。
// 「今天我该关注什么」的单一首屏；移动端经 BottomNav 作为默认入口。

import TodayView from '../../components/today/TodayView';

export const metadata = {
  title: 'Today · OSBORN PA',
};

export default function TodayPage() {
  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <TodayView />
    </div>
  );
}
