'use client';
// app/summary/page.js
// 每日摘要 — standalone briefing page (design doc 26).
//
// Why a dedicated route + not an accordion / not a goal list:
//   - The previous SummaryPanel was an accordion that pushed page
//     content down 45vh, mirroring the same UX problem we already
//     fixed for Settings (PR #10).
//   - Listing individual goal titles ("青绿间度假改造项目") inside
//     the summary blurred summary/briefing with project management.
//   - This page shows COUNTS only — landscape at a glance — and links
//     out to Goal Board / Calendar for the actual list-view surfaces.
//   - HumanerDiary (历史归档) deliberately does NOT carry summary
//     entries; this page is a LIVE view and writes nothing.

import { useEffect, useState } from 'react';
import { S, I, todayLabel } from '../../components/lib';
import { useTranslations } from 'next-intl';
import goalRepo from '../../lib/local/repos/goal';
import { deriveCounts } from '../../lib/summary';

// Re-export so existing import paths (and our unit tests that use the
// pure form) keep working.
export { deriveCounts };

const ROW = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  padding: '14px 0',
  borderBottom: '1px solid var(--border)',
};
const LABEL = { fontSize: 13, color: 'var(--text-muted)', fontFamily: 'var(--font-body)' };
const VALUE = { fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-display)', color: 'var(--text)' };

export default function SummaryPage() {
  const t=useTranslations('summaryStatus');
  const [counts, setCounts] = useState(deriveCounts(null));
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // IDB-first — instant render even offline.
      try {
        const cached = await goalRepo.getCachedGoals();
        if (!cancelled && Array.isArray(cached) && cached.length > 0) {
          setCounts(deriveCounts(cached));
          setStatus('partial');
        }
      } catch { /* cache miss is fine; fall through to network */ }

      // Background refresh from Notion.
      const inboxToken = process.env.NEXT_PUBLIC_INBOX_TOKEN;
      if (!inboxToken) {
        if (!cancelled) setStatus((s) => (s === 'loading' ? 'unavailable' : s));
        return;
      }
      try {
        const res = await fetch('/api/notion-goals', {
          headers: { Authorization: `Bearer ${inboxToken}` },
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const goals = await res.json();
        if (cancelled) return;
        if (!Array.isArray(goals)) throw new Error('invalid_response');
        goalRepo.replaceGoals(goals).catch(() => {});
        setCounts(deriveCounts(goals));
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err.message || 'Notion 连接失败');
        setStatus((s) => (s === 'partial' ? s : 'unavailable'));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return (
    <main style={{ ...S.root, padding: '24px 20px 32px', maxWidth: 540, margin: '0 auto' }} aria-label="每日摘要">
      <header style={{ marginBottom: 18 }}>
        {/* 2026-05-16 — Unified home affordance (design doc 27). Same house
            icon every page uses, replacing the legacy I.Wave wave glyph. */}
        <a href="/" style={{ ...S.hBtn, textDecoration: 'none', display: 'inline-flex', marginBottom: 14 }} title="主页" aria-label="主页">
          <I.Home />
        </a>
        <h1 style={{ ...S.title, fontSize: 22, display: 'flex', alignItems: 'center', gap: 8 }}>
          <I.Summary /> OSBORN · 每日摘要
        </h1>
        <p style={S.dateLabel}>{todayLabel()}</p>
        {error && (
          <p style={{ fontSize: 11, color: 'var(--red, #e85d5d)', marginTop: 8, fontFamily: 'var(--font-mono)' }}>
            ⚠ {status === 'partial' ? t('stale') : t('unavailable')}
          </p>
        )}
      </header>

      <section aria-label="counts">
        <div style={ROW}>
          <span style={LABEL}>🟢 今日</span>
          <span style={VALUE}>
            <span style={{ color: '#5dafb8' }}>{counts.tp ?? '—'}</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-dim)' }}> 项待办</span>
            <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{' · '}</span>
            <span style={{ color: 'var(--text-dim)', fontSize: 16 }}>{counts.td ?? '—'}</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-dim)' }}> 项已完成</span>
          </span>
        </div>
        <div style={ROW}>
          <span style={LABEL}>🟣 明日</span>
          <span style={VALUE}>
            <span style={{ color: '#7c6fe0' }}>{counts.tm ?? '—'}</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-dim)' }}> 项已安排</span>
          </span>
        </div>
        <div style={ROW}>
          <span style={LABEL}>🟡 本周</span>
          <span style={VALUE}>
            <span style={{ color: '#e8a93e' }}>{counts.wk ?? '—'}</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-dim)' }}> 项规划中</span>
          </span>
        </div>
      </section>

      {/*
        Navigation CTAs — the only way to reach individual goal titles
        from this page. The summary deliberately does NOT inline goal
        cards or project entries (design doc 26 §2 forbids).
      */}
      <nav style={{ display: 'flex', gap: 10, marginTop: 24 }} aria-label="跳转到详情">
        <a
          href="/goal"
          style={{
            flex: 1, padding: '10px 14px', borderRadius: 8,
            background: 'rgba(93,175,184,.08)', border: '1px solid rgba(93,175,184,.25)',
            color: '#5dafb8', fontSize: 13, fontWeight: 600,
            textDecoration: 'none', textAlign: 'center',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            fontFamily: 'var(--font-body)',
          }}
        >
          → 目标看板
        </a>
        <a
          href="/calendar"
          style={{
            flex: 1, padding: '10px 14px', borderRadius: 8,
            background: 'rgba(232,169,62,.08)', border: '1px solid rgba(232,169,62,.25)',
            color: '#e8a93e', fontSize: 13, fontWeight: 600,
            textDecoration: 'none', textAlign: 'center',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            fontFamily: 'var(--font-body)',
          }}
        >
          → 日程安排
        </a>
      </nav>

      <footer style={{ marginTop: 28, fontSize: 10, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
        {status === 'loading' ? '加载中…' : status === 'unavailable' ? t('unknown') : status === 'partial' ? t('cached') : '本页为实时摘要，不会归档到历史。'}
      </footer>
    </main>
  );
}
