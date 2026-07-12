'use client';
// components/strategic-radar/QuadrantBoard.jsx — the 2×2 board (design doc
// §5). Desktop renders a 2-column grid in canonical order; mobile collapses
// to one column and reorders via CSS `order` to Known Unknown → Unknown
// Unknown → Unknown Known → Known Known (decisions/exploration first).

import { useTranslations } from 'next-intl';
import InsightCard from './InsightCard';
import { QUADRANT_ORDER_DESKTOP, QUADRANT_ORDER_MOBILE } from './logic.js';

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

export default function QuadrantBoard({ quadrants, decisions, onDecided, onOpenEvidence }) {
  const t = useTranslations('strategicRadar');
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
        {QUADRANT_ORDER_DESKTOP.map((q) => {
          const items = quadrants?.[q] || [];
          return (
            <section
              key={q}
              className={`sr-q-${q}`}
              aria-label={t(LABEL_KEY[q])}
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
                  {t(LABEL_KEY[q])}
                  <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 500, color: 'var(--text-dim)' }}>{items.length}</span>
                </h2>
                <p style={{ margin: '3px 0 0', fontSize: 11, color: 'var(--text-dim)' }}>{t(HINT_KEY[q])}</p>
              </header>
              {items.length === 0 ? (
                <p style={{ fontSize: 12, color: 'var(--text-dim)', padding: '8px 0 14px' }}>{t('state_empty_quadrant')}</p>
              ) : (
                items.map((ins) => (
                  <InsightCard
                    key={ins.insight_id}
                    insight={ins}
                    decision={decisions?.[ins.insight_id] || null}
                    onDecided={onDecided}
                    onOpenEvidence={onOpenEvidence}
                  />
                ))
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
