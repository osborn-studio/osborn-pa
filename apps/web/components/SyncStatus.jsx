'use client';
// SyncStatus.jsx — global floating sync indicator (bottom-left).
// Phase A read-cache milestone surface:
//   - "上次同步 xx 秒前"   when navigator.onLine && we have a recent sync_state
//   - "离线模式"            when navigator.onLine === false
//   - "尚未同步"            when online but sync_state is empty (first load)
//
// Strictly read-only: this component never triggers a fetch. It polls IDB
// every few seconds for the latest `last_pulled_at` across the three
// repos and reflects whatever the repos have stamped.

import { useEffect, useState } from 'react';
import { readSyncState } from '../lib/local/db';

const ENTITIES = ['knowledge', 'goals', 'schedule'];
const POLL_MS = 5000;

function formatRelative(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return null;
  if (ms < 0) return '刚刚';
  if (ms < 10_000) return '刚刚';
  if (ms < 60_000) return `${Math.round(ms / 1000)} 秒前`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} 小时前`;
  return `${Math.round(ms / 86_400_000)} 天前`;
}

export default function SyncStatus() {
  const [online, setOnline] = useState(true);
  const [latest, setLatest] = useState(null); // ISO timestamp
  const [, force] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setOnline(navigator.onLine);
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const states = await Promise.all(ENTITIES.map((e) => readSyncState(e)));
        const stamps = states
          .map((s) => s?.last_pulled_at)
          .filter(Boolean)
          .sort();
        const newest = stamps.length ? stamps[stamps.length - 1] : null;
        if (!cancelled) setLatest(newest);
      } catch {
        if (!cancelled) setLatest(null);
      }
    };
    refresh();
    const id = setInterval(refresh, POLL_MS);
    // Tick the relative-time string each second without re-reading IDB.
    const tick = setInterval(() => force((n) => (n + 1) % 1_000_000), 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearInterval(tick);
    };
  }, []);

  const label = !online
    ? '离线模式'
    : latest
      ? `上次同步 ${formatRelative(latest)}`
      : '尚未同步';

  const dot = !online ? '#e85d5d' : latest ? '#5dafb8' : '#d4a96a';

  return (
    <div
      role="status"
      aria-live="polite"
      title={!online ? '当前离线，正在使用本地缓存' : latest ? `最近一次成功同步：${latest}` : '本地暂无缓存数据'}
      style={{
        position: 'fixed',
        left: 12,
        bottom: 12,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 10px',
        borderRadius: 999,
        background: 'rgba(13, 20, 32, 0.78)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        color: 'rgba(232, 230, 225, 0.7)',
        fontSize: 11,
        fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.25)',
        zIndex: 50,
        pointerEvents: 'none',
        userSelect: 'none',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: dot,
          boxShadow: `0 0 6px ${dot}`,
        }}
      />
      <span>{label}</span>
    </div>
  );
}
