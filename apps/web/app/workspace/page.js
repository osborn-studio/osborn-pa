// app/workspace/page.js — TideCalendar shell（原 / 根路由，2026-07-04
// 迁出：/ 的默认首屏让位给 Today）。?view=schedule|board|priority|
// matrix|diary 深链语义不变。

import TideCalendar from '../../components/TideCalendar';

export const metadata = {
  title: '工作台 · OSBORN PA',
};

export default async function WorkspacePage({ searchParams }) {
  const params = await searchParams;
  // Match URLSearchParams.get: repeated view parameters use the first value.
  const queryView = Array.isArray(params?.view) ? params.view[0] : params?.view;
  return <TideCalendar surface="workspace" queryView={queryView} />;
}
