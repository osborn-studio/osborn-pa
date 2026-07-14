'use client';
// components/strategic-radar/StrategicRadar.jsx — Task 9 container for the
// private /strategic-radar dashboard (design doc §5; gap report P5 inline
// styles + tokens, P7 next-intl). Fetches the current radar + history, owns
// filter/drawer/decision state, and renders the command-center layout:
//
//   header  — cadence | source coverage | last run | run button
//   filters — period | source | theme | business line | classification
//   main    — 2×2 quadrant board (mobile reorders via a scoped <style>)
//   rail    — decision queue
//   bottom  — migrations | recurring themes | GitHub inspiration | rejected
//   drawer  — evidence, source references, decision history
//
// Security ruling 2026-07-11: unlike ReviewView, this feature NEVER sends the
// shared public inbox token — NEXT_PUBLIC_* values ship in the public client
// bundle, so a header built from one is publicly forgeable. All fetches are
// same-origin with no auth header; the Supabase session cookie flows
// automatically and the server's sessionAuth is session-only. 401 → sign-in
// prompt (/login).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import QuadrantBoard from './QuadrantBoard';
import DecisionQueue from './DecisionQueue';
import RadarHistory from './RadarHistory';
import OverviewBand from './OverviewBand';
import CorpusPanel from './CorpusPanel';
import {
  QUADRANT_KEYS,
  SECTION_IDS,
  deriveViewState,
  filterInsights,
  groupByQuadrant,
  summarizeCoverage,
  isStale,
  hasPartialSource,
} from './logic.js';

const CARD = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '14px 16px',
};
const MUTED = { fontSize: 13, color: 'var(--text-dim)', margin: 0 };
const PILL = {
  fontSize: 12,
  color: 'var(--text-dim)',
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-sm)',
  padding: '4px 10px',
  whiteSpace: 'nowrap',
};

const EMPTY_FILTERS = { classification: 'all', epistemic_status: 'all', theme: 'all', business_line: 'all', query: '' };

// Static (greppable, next-intl-resolvable) i18n keys for the sticky section
// nav — one per SECTION_IDS entry (§12.4).
const SECTION_NAV_KEY = {
  overview: 'nav_overview',
  quadrants: 'nav_quadrants',
  decisions: 'nav_decisions',
  corpus: 'nav_corpus',
  history: 'nav_history',
};

const CLASSIFICATIONS = ['add', 'maintain', 'observe', 'close', 'drop'];
const STATUSES = ['fact', 'user_confirmed', 'inference', 'hypothesis', 'open_question'];

export default function StrategicRadar() {
  const t = useTranslations('strategicRadar');

  const [current, setCurrent] = useState(null);
  const [history, setHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null); // { status } | null
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [drawerInsight, setDrawerInsight] = useState(null);
  const [runState, setRunState] = useState('idle'); // idle | running | done
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const [cur, hist] = await Promise.all([
          fetch('/api/strategic-radar/current'),
          fetch('/api/strategic-radar/history?limit=12'),
        ]);
        if (cancelled) return;
        if (cur.status === 401) {
          setError({ status: 401 });
          setLoading(false);
          return;
        }
        if (!cur.ok) {
          setError({ status: cur.status || 500 });
          setLoading(false);
          return;
        }
        setCurrent(await cur.json());
        setHistory(hist.ok ? await hist.json() : { snapshots: [], migrations: [] });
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

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  const runNow = useCallback(async () => {
    if (runState === 'running') return;
    setRunState('running');
    try {
      const res = await fetch('/api/strategic-radar/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cadence: current?.snapshot?.cadence || 'weekly' }),
      });
      setRunState(res.ok ? 'done' : 'idle');
      if (res.ok) setTimeout(() => setRunState('idle'), 2500);
    } catch {
      setRunState('idle');
    }
  }, [runState, current]);

  const onDecided = useCallback(() => reload(), [reload]);

  const viewState = deriveViewState({ loading, error, current });

  // Flatten → filter → regroup so the filter bar drives every quadrant.
  const flatInsights = useMemo(() => {
    if (!current?.quadrants) return [];
    return QUADRANT_KEYS.flatMap((q) => current.quadrants[q] || []);
  }, [current]);
  const filteredQuadrants = useMemo(
    () => groupByQuadrant(filterInsights(flatInsights, filters)),
    [flatInsights, filters],
  );

  const coverage = summarizeCoverage(current?.source_coverage);
  const warnings = current?.staleness_warnings || [];
  const stale = isStale(warnings);
  const partial = hasPartialSource(current?.source_coverage);

  // Command-center derived context (requirement §12.2/§12.3).
  const overview = current?.overview || null;
  const hasCorpus = Boolean(overview);
  const periodStart = current?.snapshot?.period_start || null;
  const migrations = history?.migrations || [];

  const setFilter = (k, v) => setFilters((f) => ({ ...f, [k]: v }));

  return (
    <div style={{ maxWidth: 1160, margin: '0 auto', padding: '20px 16px calc(90px + env(safe-area-inset-bottom, 0px))' }}>
      {/* Sticky section nav (requirement §12.4): jump between the five
          anchored sections. Kept keyboard-accessible via plain anchors. */}
      <style>{`
        .sr-secnav { position: sticky; top: 0; z-index: 40; display: flex; flex-wrap: wrap; gap: 6px;
          padding: 8px 0; margin-bottom: 8px; background: var(--bg-0);
          border-bottom: 1px solid var(--border); }
        .sr-secnav a { display: inline-flex; align-items: center; min-height: 36px; padding: 0 12px;
          font-size: 12px; color: var(--text-dim); text-decoration: none;
          border: 1px solid var(--border); border-radius: var(--radius-md); background: rgba(255,255,255,0.03); }
        .sr-secnav a:hover, .sr-secnav a:focus-visible { color: var(--primary); border-color: var(--border-glow); }
        .sr-section { scroll-margin-top: 60px; }
      `}</style>

      {/* ── Header ── */}
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
            {t('title')}
          </h1>
          <p style={{ ...MUTED, marginTop: 4 }}>{t('subtitle')}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {current?.snapshot?.cadence && (
            <span style={PILL}>{t('cadence')}: {t(`cadence_${current.snapshot.cadence}`)}</span>
          )}
          <span style={{ ...PILL, color: coverage.ok ? 'var(--text-dim)' : 'var(--yellow)' }}>
            {t('sourceCoverage')}: {coverage.ok ? t('sourcesOk', { count: coverage.total }) : t('sourcesFailed', { count: coverage.failedCount })}
          </span>
          {current?.snapshot?.generated_at && (
            <span style={PILL}>{t('lastRun')}: {String(current.snapshot.generated_at).slice(0, 10)}</span>
          )}
          <button
            type="button"
            onClick={runNow}
            disabled={runState === 'running'}
            style={{
              minHeight: 44, padding: '0 18px', fontSize: 13, fontWeight: 600,
              borderRadius: 'var(--radius-md)', border: '1px solid var(--border-glow)',
              background: 'var(--glass)', color: 'var(--primary)', cursor: 'pointer',
              opacity: runState === 'running' ? 0.6 : 1, fontFamily: 'var(--font-body)',
            }}
          >
            {runState === 'running' ? t('running') : runState === 'done' ? t('running') : t('runNow')}
          </button>
        </div>
      </header>

      {/* ── Sticky section nav (five anchored sections, §12.4) ── */}
      {viewState === 'ready' && (
        <nav className="sr-secnav" aria-label={t('overviewTitle')}>
          {SECTION_IDS.map((id) => (
            <a key={id} href={`#${id}`}>{t(SECTION_NAV_KEY[id])}</a>
          ))}
        </nav>
      )}

      {/* ── Warnings ── */}
      {viewState === 'ready' && stale && (
        <div role="status" style={{ ...CARD, borderColor: 'var(--yellow)', marginBottom: 12, color: 'var(--yellow)', fontSize: 13 }}>
          ⚠ {t('warn_stale')}
        </div>
      )}
      {viewState === 'ready' && partial && (
        <div role="status" style={{ ...CARD, borderColor: 'var(--yellow)', marginBottom: 12, color: 'var(--yellow)', fontSize: 13 }}>
          ⚠ {t('warn_partial_source')} — {t('warn_partial_source_detail', { sources: coverage.failedSources.join(', ') })}
        </div>
      )}

      {/* ── States ── */}
      {viewState === 'loading' && <p style={{ ...MUTED, padding: '40px 0', textAlign: 'center' }}>{t('state_loading')}</p>}

      {viewState === 'error' && (
        <div style={{ ...CARD, textAlign: 'center', padding: '32px 16px' }}>
          {error?.status === 401 ? (
            <>
              <p style={{ ...MUTED, marginBottom: 12 }}>{t('error_signin')}</p>
              <a href="/login" style={{ color: 'var(--primary)', fontSize: 13, textDecoration: 'none' }}>{t('error_signin_cta')} →</a>
            </>
          ) : (
            <>
              <p style={{ ...MUTED, marginBottom: 12 }}>{t('error_generic')}</p>
              <button type="button" onClick={reload} style={{ ...PILL, minHeight: 44, cursor: 'pointer', color: 'var(--primary)' }}>{t('retry')}</button>
            </>
          )}
        </div>
      )}

      {viewState === 'empty' && (
        <div style={{ ...CARD, textAlign: 'center', padding: '40px 20px' }}>
          <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)', margin: '0 0 8px' }}>{t('state_empty')}</p>
          <p style={{ ...MUTED, maxWidth: 460, margin: '0 auto 16px' }}>{t('state_empty_hint')}</p>
          <button type="button" onClick={runNow} disabled={runState === 'running'} style={{ ...PILL, minHeight: 44, cursor: 'pointer', color: 'var(--primary)' }}>
            {runState === 'running' ? t('running') : t('runNow')}
          </button>
        </div>
      )}

      {viewState === 'ready' && (
        <>
          {/* ── 1. 总览 (Overview band; collapses when overview is null) ── */}
          <div id="overview" className="sr-section">
            <OverviewBand overview={overview} sourceCoverage={current.source_coverage} lastRun={current.snapshot?.generated_at} />
          </div>

          {/* ── 2. 四象限 (command-center core) ── */}
          <section id="quadrants" className="sr-section" aria-label={t('nav_quadrants')} style={{ marginBottom: 20 }}>
            {/* Filters (design doc §5) drive every quadrant. */}
            <div aria-label={t('filters')} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              <FilterSelect label={t('filter_classification')} value={filters.classification} onChange={(v) => setFilter('classification', v)}
                options={[['all', t('filter_all')], ...CLASSIFICATIONS.map((c) => [c, t(`classification_${c}`)])]} />
              <FilterSelect label={t('filter_status')} value={filters.epistemic_status} onChange={(v) => setFilter('epistemic_status', v)}
                options={[['all', t('filter_all')], ...STATUSES.map((s) => [s, t(`status_${s}`)])]} />
              <input
                type="search"
                aria-label={t('filter_search')}
                placeholder={t('filter_search')}
                value={filters.query}
                onChange={(e) => setFilter('query', e.target.value)}
                style={{
                  minHeight: 44, flex: '1 1 200px', minWidth: 160,
                  background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 13,
                  padding: '0 12px', fontFamily: 'var(--font-body)', outline: 'none',
                }}
              />
            </div>

            <QuadrantBoard
              quadrants={filteredQuadrants}
              decisions={current.decisions}
              periodStart={periodStart}
              migrations={migrations}
              hasCorpus={hasCorpus}
              onDecided={onDecided}
              onOpenEvidence={setDrawerInsight}
            />
          </section>

          {/* ── 3. 待决策 ── */}
          <section id="decisions" className="sr-section" aria-label={t('nav_decisions')} style={{ marginBottom: 20 }}>
            <DecisionQueue
              quadrants={filteredQuadrants}
              decisions={current.decisions}
              onOpenEvidence={setDrawerInsight}
            />
          </section>

          {/* ── 4. 语料与证据 ── */}
          <div id="corpus" className="sr-section" style={{ marginBottom: 20 }}>
            <CorpusPanel />
          </div>

          {/* ── 5. 历史 ── */}
          <section id="history" className="sr-section" aria-label={t('nav_history')}>
            <RadarHistory current={current} history={history} />
          </section>
        </>
      )}

      {/* ── Evidence drawer ── */}
      {drawerInsight && (
        <EvidenceDrawer insight={drawerInsight} decisions={current?.decisions} onClose={() => setDrawerInsight(null)} t={t} />
      )}
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label style={{ display: 'inline-flex', flexDirection: 'column', gap: 3 }}>
      <span style={{ fontSize: 10, color: 'var(--text-dim)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          minHeight: 44, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 13, padding: '0 10px',
          fontFamily: 'var(--font-body)', outline: 'none', cursor: 'pointer',
        }}
      >
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function EvidenceDrawer({ insight, decisions, onClose, t }) {
  const d = decisions?.[insight.insight_id];
  return (
    <div
      role="dialog"
      aria-label={t('evidenceDrawerTitle')}
      style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(420px, 92vw)', zIndex: 60,
        background: 'var(--bg-1)', borderLeft: '1px solid var(--border-glow)',
        padding: '20px 18px', overflowY: 'auto', boxShadow: '-8px 0 24px rgba(0,0,0,0.3)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{t('evidenceDrawerTitle')}</h2>
        <button type="button" onClick={onClose} aria-label={t('close')} style={{ minHeight: 44, minWidth: 44, background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: 20, cursor: 'pointer' }}>×</button>
      </div>
      <h3 style={{ fontSize: 14, color: 'var(--text)', margin: '0 0 8px' }}>{insight.title}</h3>
      <p style={{ ...MUTED, marginBottom: 14 }}>{insight.rationale}</p>
      <section style={{ marginBottom: 14 }}>
        <h4 style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-dim)', margin: '0 0 6px' }}>{t('sourceReferences')}</h4>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {(insight.signal_ids || []).map((s) => (
            <li key={s} style={{ fontSize: 12, color: 'var(--text-dim)', fontFamily: 'var(--font-mono, monospace)' }}>{s}</li>
          ))}
        </ul>
      </section>
      <section>
        <h4 style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-dim)', margin: '0 0 6px' }}>{t('decisionHistory')}</h4>
        {d ? (
          <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: 0 }}>
            {t(`action_${d.action}`)} · {String(d.decided_at || '').slice(0, 10)}
            {d.reason ? ` — ${d.reason}` : ''}
          </p>
        ) : (
          <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: 0 }}>{t('decisionState_none')}</p>
        )}
      </section>
    </div>
  );
}
