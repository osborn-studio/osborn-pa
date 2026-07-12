// app/morning/page.js — 2026-07-12 CTO Amendment #2：/morning 永久重定向至
// /today。旧书签保留 301 语义，导航条中移除入口（Task 2）。

import { permanentRedirect } from 'next/navigation';

export const metadata = {
  title: '晨间曜市 · OSBORN PA',
};

export default function MorningPage() {
  permanentRedirect('/today');
}
