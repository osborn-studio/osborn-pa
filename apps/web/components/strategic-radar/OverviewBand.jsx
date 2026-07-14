'use client';
// components/strategic-radar/OverviewBand.jsx — the 总览 band at the top of
// the command center (requirement §12.2/§12.4). Projects the corpus overview
// document (current.overview) into:
//   • three numbered strategic motifs (母题),
//   • one prominent one-line verdict (总判断),
//   • the 90-day allocation as labelled share bars,
//   • a collapsed <details> list of paused / parked lines,
//   • baseline coverage (frozen in the overview metadata) shown side-by-side
//     with the LIVE source coverage from the current snapshot + last run time.
//
// The overview is an ADDITIVE enrichment: when it is null (no overview corpus
// doc yet) the band renders nothing and the page falls back to its header.
// Session-only data (already fetched by the container) — this component never
// fetches and never touches a forgeable NEXT_PUBLIC_* token.

import { useTranslations } from 'next-intl';
import { overviewMotifs, overviewAllocation, summarizeCoverage } from './logic.js';

const CARD = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '16px 18px',
  marginBottom: 16,
};
const H = {
  margin: '0 0 8px',
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
};
const MUTED = { fontSize: 12, color: 'var(--text-dim)', margin: 0 };

function CoverageList({ entries }) {
  if (!entries.length) return <p style={MUTED}>—</p>;
  return (
    <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 3 }}>
      {entries.map(([k, v]) => (
        <li key={k} style={{ fontSize: 12, color: 'var(--text-dim)', display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{k}</span>
          <span style={{ color: 'var(--text)', fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-mono, monospace)' }}>
            {typeof v === 'object' && v !== null ? (v.count ?? v.total ?? '·') : String(v)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function OverviewBand({ overview, sourceCoverage, lastRun }) {
  const t = useTranslations('strategicRadar');

  // Null overview → collapse the band entirely (requirement §12.2: graceful).
  if (!overview) return null;

  const motifs = overviewMotifs(overview);
  const verdict = overview.metadata?.verdict || '';
  const allocation = overviewAllocation(overview);
  const paused = Array.isArray(overview.metadata?.paused) ? overview.metadata.paused : [];
  const baselineCoverage = overview.metadata?.baseline_coverage || {};
  const baselineEntries = Object.entries(baselineCoverage);
  const liveEntries = Object.entries(sourceCoverage || {});
  const live = summarizeCoverage(sourceCoverage);

  return (
    <section aria-label={t('overviewTitle')} style={CARD}>
      <h2 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
        {t('overviewTitle')}
      </h2>

      {/* one-line verdict — the most prominent element */}
      {verdict && (
        <div style={{ marginBottom: 16 }}>
          <h3 style={H}>{t('verdictTitle')}</h3>
          <p style={{ margin: 0, fontSize: 16, lineHeight: 1.5, fontWeight: 600, color: 'var(--text)' }}>{verdict}</p>
        </div>
      )}

      {/* three numbered strategic motifs */}
      {motifs.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <h3 style={H}>{t('motifsTitle')}</h3>
          <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {motifs.map((m, i) => (
              <li key={i} style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>{m}</li>
            ))}
          </ol>
        </div>
      )}

      {/* 90-day allocation as labelled share bars */}
      {allocation.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <h3 style={H}>{t('allocationTitle')}</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {allocation.map((a, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 3 }}>
                    <span style={{ fontSize: 12, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.item}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{a.share}%</span>
                  </div>
                  <div style={{ height: 6, borderRadius: 'var(--radius-sm)', background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.max(0, Math.min(100, a.share))}%`, height: '100%', background: 'var(--primary)' }} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* coverage: baseline (frozen) side-by-side with live + last run */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginBottom: paused.length ? 14 : 0 }}>
        <div>
          <h3 style={H}>{t('coverageBaseline')}</h3>
          <CoverageList entries={baselineEntries} />
        </div>
        <div>
          <h3 style={H}>
            {t('coverageLive')}
            <span style={{ marginLeft: 6, color: live.ok ? 'var(--text-dim)' : 'var(--yellow)' }}>
              {live.ok ? t('sourcesOk', { count: live.total }) : t('sourcesFailed', { count: live.failedCount })}
            </span>
          </h3>
          <CoverageList entries={liveEntries} />
          {lastRun && (
            <p style={{ ...MUTED, marginTop: 6 }}>{t('lastRun')}: {String(lastRun).slice(0, 10)}</p>
          )}
        </div>
      </div>

      {/* paused / parked — collapsed, secondary */}
      {paused.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-dim)', minHeight: 28, display: 'flex', alignItems: 'center' }}>
            {t('pausedTitle')} · {paused.length}
          </summary>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {paused.map((p, i) => (
              <span key={i} style={{ fontSize: 12, color: 'var(--text-dim)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '3px 8px' }}>{p}</span>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
