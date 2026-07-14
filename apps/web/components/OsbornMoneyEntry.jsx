'use client';
// components/OsbornMoneyEntry.jsx — 顶栏右上角的 Osborn Money 产品入口。
//
// OSBORN PA 没有全局 <header>；跨页面的公共 chrome（BottomNav /
// SyncStatus / VoiceCommandFAB）统一以 fixed 组件挂在 app/layout.js。
// 本入口沿用同一惯例：右上角固定一枚克制的深绿系钱币图标，点开
// Osborn Money 私人财务驾驶舱（新标签页）。
//
// 显隐策略：
//   - auth 流程页无 session，隐藏（与 BottomNav 同步）。
//   - shell 界面（/workspace、/knowledge、/summary、/portal）本身已带
//     顶栏右上角工具簇（TideCalendar 等），此处隐藏以免与既有图标重叠；
//     其余页面（Today 首屏、日程、目标、复盘、设置…）右上角为空，正好承载。

import { usePathname } from 'next/navigation';

// 生产部署地址。未来域名切到 gilbertchen.com。
// TODO: switch to https://gilbertchen.com once DNS is bound
const OSBORN_MONEY_URL = 'https://osborn-money.vercel.app';

// 这些前缀下不渲染：auth 流程页 + 自带右上角顶栏工具簇的 shell 界面。
const HIDDEN_PREFIXES = [
  '/login',
  '/register',
  '/auth',
  '/workspace',
  '/knowledge',
  '/summary',
  '/portal',
];

// 深绿系，克制。刻意区别于 PA 主题的青绿(--primary #4ecdc4)，让财务
// 产品入口在视觉上自成一类，又不喧宾夺主。
const MONEY_GREEN = '#3f9d78';

export default function OsbornMoneyEntry() {
  const pathname = usePathname() || '/';
  if (HIDDEN_PREFIXES.some((p) => pathname.startsWith(p))) return null;

  return (
    <a
      href={OSBORN_MONEY_URL}
      target="_blank"
      rel="noopener noreferrer"
      title="Osborn Money"
      aria-label="Osborn Money 私人财务驾驶舱"
      style={{
        position: 'fixed',
        top: 'calc(10px + env(safe-area-inset-top, 0px))',
        right: 'calc(12px + env(safe-area-inset-right, 0px))',
        zIndex: 60,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 36,
        height: 36,
        borderRadius: 10,
        background: 'rgba(13, 20, 32, 0.78)',
        border: '1px solid rgba(63, 157, 120, 0.30)',
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.25)',
        color: MONEY_GREEN,
        textDecoration: 'none',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      {/* 钱币 + 账本竖线：外圈硬币，中间一道货币竖杠加上下短横，
          几何、抽象、不锁定具体币种符号。线宽 1.8，与 PA 现有
          I.* 图标（16×16 / strokeWidth 2）风格一致。 */}
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 6.75v10.5" />
        <path d="M9.5 9.25h5" />
        <path d="M9.5 14.75h5" />
      </svg>
    </a>
  );
}
