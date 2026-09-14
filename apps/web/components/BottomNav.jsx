'use client';
// components/BottomNav.jsx — 移动端底部 tab 导航（blueprint v2 §7 设计
// 原则③）。真 media query 控制显隐（globals.css 的 .pa-bottom-nav，
// ≥768px 隐藏）— 不做 JS 视口探测，避免 SSR hydration 漂移
// （VoiceCommandFAB 的老问题）。VoiceCommandFAB 的移动端 bottom 偏移
// （76px）正好给本条留出了空间。

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useShellEnabled } from './shell/ShellContext';

const TABS = [
  { key: 'today', href: '/today', icon: '☀️' },
  { key: 'calendar', href: '/calendar', icon: '📅' },
  { key: 'goals', href: '/goal', icon: '🎯' },
  { key: 'knowledge', href: '/knowledge', icon: '📚' },
  { key: 'me', href: '/settings/account', icon: '👤' },
];

// 这些前缀下不渲染（auth 流程页无 session，导航无意义）。
const HIDDEN_PREFIXES = ['/login', '/register', '/auth'];

export default function BottomNav() {
  const pathname = usePathname() || '/';
  const t = useTranslations('nav');
  const shellEnabled = useShellEnabled();

  if (shellEnabled) return null;

  if (HIDDEN_PREFIXES.some((p) => pathname.startsWith(p))) return null;

  return (
    <nav className="pa-bottom-nav" aria-label={t('mainNav')}>
      {TABS.map((tab) => {
        const active = pathname === tab.href || (tab.href !== '/' && pathname.startsWith(tab.href));
        return (
          <a
            key={tab.key}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`pa-bottom-nav-item${active ? ' pa-bottom-nav-active' : ''}`}
          >
            <span aria-hidden="true" style={{ fontSize: 18, lineHeight: 1 }}>{tab.icon}</span>
            <span style={{ fontSize: 10, marginTop: 3 }}>{t(tab.key)}</span>
          </a>
        );
      })}
    </nav>
  );
}
