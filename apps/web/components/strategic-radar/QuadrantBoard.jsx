'use client';
// components/strategic-radar/QuadrantBoard.jsx — the fixed 2×2 board and the
// core of the command center (requirement §12.3). Desktop renders a 2-column
// grid in canonical order; mobile collapses to one column and reorders via
// CSS `order` to Known Unknown → Unknown Unknown → Unknown Known → Known
// Known (decisions/exploration first).
//
// Each quadrant header carries its density stats — total, 新增 (first seen
// this period), 待决策 (undecided / observe past review) and 迁入/迁出
// (from history.migrations) — via the pure quadrantStats helper. High-value
// cards show by default; weak / low-confidence cards fold behind an explicit
// "展开 N 条低置信/弱信号" control so the board never floods (§12.6).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import InsightCard from './InsightCard';
import {
  QUADRANT_ORDER_DESKTOP,
  QUADRANT_ORDER_MOBILE,
  quadrantStats,
  foldInsights,
} from './logic.js';

// Explicit (static) i18n keys so next-intl can resolve them and the label
// namespace is greppable.
const LABEL_KEY = {
  known_known: 'quadrant_known_known',
  known_unknown: 'quadrant_known_unknown',
  unknown_known: 'quadrant_unknown_known',
  unknown_unknown: 'quadrant_unknown_unknown',
};
const HINT_KEY = {
  known_known: 'quadrant_known_known_hint',
  known_unknown: 'quadrant_known_unknown_hint',
  unknown_known: 'quadrant_unknown_known_hint',
  unknown_unknown: 'quadrant_unknown_unknown_hint',
};

const STAT = { fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' };

function Quadrant({ quadrant, items, decisions, periodStart, migrations, hasCorpus, onDecided, onOpenEvidence }) {
  const t = useTranslations('strategicRadar');
  const [expanded, setExpanded] = useState(false);

  const stats = quadrantStats(items, decisions, { periodStart, migrations, quadrant });
  const { visible, folded } = foldInsights(items);
  const shown = expanded ? [...visible, ...folded] : visible;

  return (
    <section
      className={`sr-q-${quadrant}`}
      aria-label={t(LABEL_KEY[quadrant])}
      style={{
        background: 'var(--glass)',
        border: '1px solid var(--border-glow)',
        borderRadius: 'var(--radius-lg)',
        padding: '14px 14px 8px',
        minHeight: 120,
      }}
    >
      <header style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
          {t(LABEL_KEY[quadrant])}
          <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 500, color: 'var(--text-dim)' }}>{stats.total}</span>
        </h2>
        {/* density stats — total | 新增 | 待决策 | 迁入/迁出 */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, margin: '6px 0 0' }}>
          <span style={STAT}>{t('stat_new')}: <b style={{ color: 'var(--text)' }}>{stats.new}</b></span>
          <span style={STAT}>{t('stat_pending')}: <b style={{ color: stats.pending ? 'var(--primary)' : 'var(--text)' }}>{stats.pending}</b></span>
          {(stats.migratedIn > 0 || stats.migratedOut > 0) && (
            <span style={STAT}>{t('stat_migrated_in')} {stats.migratedIn} · {t('stat_migrated_out')} {stats.migratedOut}</span>
          )}
        </div>
        <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--text-dim)' }}>{t(HINT_KEY[quadrant])}</p>
      </header>

      {stats.total === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--text-dim)', padding: '8px 0 14px' }}>{t('state_empty_quadrant')}</p>
      ) : (
        <>
          {shown.map((ins) => (
            <InsightCard
              key={ins.insight_id}
              insight={ins}
              decision={decisions?.[ins.insight_id] || null}
              hasCorpus={hasCorpus}
              onDecided={onDecided}
              onOpenEvidence={onOpenEvidence}
            />
          ))}
          {folded.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{
                width: '100%', minHeight: 40, marginBottom: 8,
                background: 'none', border: '1px dashed var(--border)',
                borderRadius: 'var(--radius-md)', color: 'var(--text-dim)',
                fontSize: 12, cursor: 'pointer', fontFamily: 'var(--font-body)',
              }}
            >
              {expanded ? t('fold_hide') : t('fold_show', { count: folded.length })}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export default function QuadrantBoard({ quadrants, decisions, periodStart, migrations, hasCorpus, onDecided, onOpenEvidence }) {
  const mobileOrderCss = QUADRANT_ORDER_MOBILE.map((k, i) => `.sr-q-${k}{order:${i};}`).join(' ');

  return (
    <div>
      <style>{`
        .sr-quadgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
        @media (max-width: 640px) {
          .sr-quadgrid { grid-template-columns: 1fr; }
          ${mobileOrderCss}
        }
      `}</style>
      <div className="sr-quadgrid">
        {QUADRANT_ORDER_DESKTOP.map((q) => (
          <Quadrant
            key={q}
            quadrant={q}
            items={quadrants?.[q] || []}
            decisions={decisions}
            periodStart={periodStart}
            migrations={migrations}
            hasCorpus={hasCorpus}
            onDecided={onDecided}
            onOpenEvidence={onOpenEvidence}
          />
        ))}
      </div>
    </div>
  );
}
