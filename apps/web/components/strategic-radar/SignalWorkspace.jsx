'use client';
// components/strategic-radar/SignalWorkspace.jsx — Task 12 (plan §Task 12;
// design doc §6). The redesigned Strategic Radar workspace.
//
// Layout:
//   • Top summary bar    — 添加信号 / 刷新 / 更新时间 buttons and pills.
//   • Left rail          — status filters (high_impact / needs_validation /
//                          watching) + relation filters (goal / project /
//                          investment).
//   • Main               — impact-ordered signal cards, driven by the
//                          production adapter (see redesign-adapter.js).
//   • Detail             — evidence, decision history, action conversion
//                          (SignalDetail.jsx).
//
// Filter/selection state is URL-backed via next/navigation search params so
// deep links round-trip and the browser back button works.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import SignalCard from './SignalCard';
import SignalDetail from './SignalDetail';

const STATUSES = ['high_impact', 'needs_validation', 'watching'];
const RELATION_KINDS = ['goal', 'project', 'investment'];

const CARD = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '14px 16px',
};

const PILL = {
  fontSize: 12,
  color: 'var(--text-dim)',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-sm)',
  padding: '4px 10px',
  whiteSpace: 'nowrap',
};

const CTA = {
  minHeight: 44,
  padding: '0 16px',
  fontSize: 13,
  fontWeight: 600,
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--border-glow)',
  background: 'var(--glass)',
  color: 'var(--primary)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const FILTER_BTN = (active) => ({
  minHeight: 44,
  padding: '0 12px',
  fontSize: 12,
  fontWeight: 600,
  textAlign: 'left',
  borderRadius: 'var(--radius-md)',
  border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
  background: active ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.02)',
  color: active ? 'var(--primary)' : 'var(--text)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
  display: 'block',
  width: '100%',
});

const STATUS_KEY = {
  high_impact: 'signal_status_high_impact',
  needs_validation: 'signal_status_needs_validation',
  watching: 'signal_status_watching',
};
const RELATION_KEY = {
  goal: 'relation_goal',
  project: 'relation_project',
  investment: 'relation_investment',
};

export default function SignalWorkspace() {
  const t = useTranslations('strategicRadar');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const status = searchParams?.get('status') || 'all';
  const relation = searchParams?.get('relation') || 'all';
  const selectedId = searchParams?.get('selected') || null;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null); // {status:number}
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch('/api/strategic-radar/signals');
        if (cancelled) return;
        if (res.status === 401) {
          setError({ status: 401 });
          setLoading(false);
          return;
        }
        if (!res.ok) {
          setError({ status: res.status || 500 });
          setLoading(false);
          return;
        }
        setData(await res.json());
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError({ status: 500 });
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const updateParam = useCallback(
    (key, value) => {
      const next = new URLSearchParams(searchParams?.toString() || '');
      if (!value || value === 'all') next.delete(key);
      else next.set(key, value);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [router, pathname, searchParams],
  );

  const setStatusFilter = (s) => updateParam('status', s);
  const setRelationFilter = (r) => updateParam('relation', r);
  const selectSignal = (id) => updateParam('selected', id);

  const filtered = useMemo(() => {
    if (!data?.signals) return [];
    return data.signals.filter((s) => {
      if (status !== 'all' && s.status !== status) return false;
      if (relation !== 'all') {
        const kinds = new Set((s.relations || []).map((r) => r.kind));
        if (!kinds.has(relation)) return false;
      }
      return true;
    });
  }, [data, status, relation]);

  const selected = useMemo(() => {
    if (!selectedId || !data?.signals) return filtered[0] || null;
    return data.signals.find((s) => s.id === selectedId) || filtered[0] || null;
  }, [selectedId, data, filtered]);

  const refresh = () => setReloadKey((k) => k + 1);

  return (
    <div style={{ maxWidth: 1240, margin: '0 auto', padding: '20px 16px calc(90px + env(safe-area-inset-bottom, 0px))', fontFamily: 'var(--font-body)', color: 'var(--text)' }}>
      <style>{`
        .sw-body { display: grid; grid-template-columns: 220px minmax(0,1fr) 340px; gap: 16px; align-items: start; }
        @media (max-width: 1080px) { .sw-body { grid-template-columns: 200px minmax(0,1fr); } .sw-detail { grid-column: 1 / -1; } }
        @media (max-width: 720px) { .sw-body { grid-template-columns: 1fr; } .sw-rail { order: -1; } }
      `}</style>

      {/* Top summary bar */}
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-display)' }}>
            {t('signals_title')}
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-dim)' }}>{t('signals_subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={PILL}>
            {t('signals_total')}: {data?.summary?.total ?? 0}
          </span>
          {data?.generatedAt && (
            <span style={PILL}>
              {t('signal_refresh_time')}: {String(data.generatedAt).slice(0, 10)}
            </span>
          )}
          <button type="button" onClick={refresh} style={CTA} aria-label={t('signals_refresh')}>
            {t('signals_refresh')}
          </button>
          <button type="button" style={CTA} aria-label={t('add_signal')} onClick={() => router.push('/strategic-radar?panel=add_signal')}>
            + {t('add_signal')}
          </button>
        </div>
      </header>

      {loading && (
        <p style={{ padding: '40px 0', textAlign: 'center', fontSize: 13, color: 'var(--text-dim)' }}>
          {t('state_loading')}
        </p>
      )}
      {error && (
        <div style={{ ...CARD, textAlign: 'center', padding: '32px 16px' }}>
          {error.status === 401 ? (
            <>
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-dim)' }}>{t('error_signin')}</p>
              <a href="/login" style={{ color: 'var(--primary)', fontSize: 13 }}>{t('error_signin_cta')} →</a>
            </>
          ) : (
            <>
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-dim)' }}>{t('error_generic')}</p>
              <button type="button" onClick={refresh} style={CTA}>{t('retry')}</button>
            </>
          )}
        </div>
      )}

      {!loading && !error && (
        <div className="sw-body">
          {/* Left rail: status + relation filters */}
          <aside className="sw-rail" aria-label={t('filters')}>
            <section style={{ ...CARD, marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <p style={{ margin: 0, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-dim)' }}>
                {t('signal_status_filter')}
              </p>
              <button type="button" onClick={() => setStatusFilter('all')} style={FILTER_BTN(status === 'all')}>
                {t('filter_all')}
              </button>
              {STATUSES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatusFilter(s)}
                  style={FILTER_BTN(status === s)}
                  aria-pressed={status === s}
                >
                  {t(STATUS_KEY[s])} · {data?.summary?.byStatus?.[s] ?? 0}
                </button>
              ))}
            </section>
            <section style={{ ...CARD, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <p style={{ margin: 0, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-dim)' }}>
                {t('signal_relation_filter')}
              </p>
              <button type="button" onClick={() => setRelationFilter('all')} style={FILTER_BTN(relation === 'all')}>
                {t('filter_all')}
              </button>
              {RELATION_KINDS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRelationFilter(r)}
                  style={FILTER_BTN(relation === r)}
                  aria-pressed={relation === r}
                >
                  {t(RELATION_KEY[r])} · {data?.summary?.byRelation?.[r] ?? 0}
                </button>
              ))}
            </section>
          </aside>

          {/* Main: signal cards */}
          <main style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filtered.length === 0 ? (
              <div style={{ ...CARD, textAlign: 'center', padding: '32px 16px' }}>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)' }}>{t('signal_empty_list')}</p>
              </div>
            ) : (
              filtered.map((sig) => (
                <SignalCard
                  key={sig.id}
                  signal={sig}
                  selected={selected?.id === sig.id}
                  onSelect={selectSignal}
                />
              ))
            )}
          </main>

          {/* Detail: evidence + decision history + action conversion */}
          <div className="sw-detail">
            {selected ? (
              <SignalDetail signal={selected} onActionApplied={() => refresh()} />
            ) : (
              <div style={{ ...CARD, textAlign: 'center', color: 'var(--text-dim)', fontSize: 13 }}>
                {t('signal_detail_empty')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
