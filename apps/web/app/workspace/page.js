// app/workspace/page.js — TideCalendar shell（原 / 根路由，2026-07-04
// 迁出：/ 的默认首屏让位给 Today）。?view=schedule|board|priority|
// matrix|diary 深链语义不变。

import TideCalendar from '../../components/TideCalendar';

export const metadata = {
  title: '工作台 · OSBORN PA',
};

export default function WorkspacePage() {
  return <TideCalendar surface="workspace" />;
}
