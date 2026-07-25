// app/page.js — 默认首屏是 /workspace（2026-07-12 Fable 5 CTO Amendment #2
// 反转 2026-07-04 决策）。TideCalendar shell 是 OSBORN PA 的家。
//
// 旧深链保留：`/?view=priority|matrix|diary|…` 系老书签与站内历史链接，
// 原样转发到 /workspace 同参数，一个不断。

import { redirect } from 'next/navigation';

const SHELL_VIEWS = new Set(['schedule', 'workspace', 'board', 'priority', 'matrix', 'diary', 'gantt']);

export default async function Home({ searchParams }) {
  const view = (await searchParams)?.view;
  if (view && SHELL_VIEWS.has(view)) {
    redirect(`/workspace?view=${view}`);
  }
  redirect('/workspace');
}
