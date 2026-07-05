// app/page.js — 默认首屏是工作台（/workspace，TideCalendar shell）。
// owner 决策 2026-07-05：默认进入 /today 显得突兀且不便日常使用，改回工作台。
//
// 旧深链保留：`/?view=priority|matrix|diary|…` 系老书签与站内历史链接，
// 原样转发到 /workspace 同参数，一个不断。

import { redirect } from 'next/navigation';

const SHELL_VIEWS = new Set(['schedule', 'workspace', 'board', 'priority', 'matrix', 'diary', 'gantt']);

export default function Home({ searchParams }) {
  const view = searchParams?.view;
  if (view && SHELL_VIEWS.has(view)) {
    redirect(`/workspace?view=${view}`);
  }
  redirect('/workspace');
}
