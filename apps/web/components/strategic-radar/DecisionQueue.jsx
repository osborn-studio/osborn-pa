'use client';
// components/strategic-radar/DecisionQueue.jsx — right rail (design doc §5).
// Surfaces insights that still need a decision: undecided, or observed but
// past their review_at date. Derived purely via pendingInsights so it stays
// in sync with the filtered board.

import { useTranslations } from 'next-intl';
import { pendingInsights } from './logic.js';

export default function DecisionQueue({ quadrants, decisions, onOpenEvidence }) {
  const t = useTranslations('strategicRadar');
  const pending = pendingInsights(quadrants, decisions);

  return (
    <section
      aria-label={t('decisionQueueTitle')}
      style={{
        background: 'var(--glass)',
        border: '1px solid var(--border-glow)',
        borderRadius: 'var(--radius-lg)',
        padding: '14px 14px',
        position: 'sticky',
        top: 16,
      }}
    >
      <h2 style={{ margin: '0 0 10px', fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-dim)' }}>
        {t('decisionQueueTitle')}
        <span style={{ marginLeft: 6, color: 'var(--primary)' }}>{pending.length}</span>
      </h2>
      {pending.length === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: 0 }}>{t('decisionQueueEmpty')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {pending.map((ins) => (
            <li key={ins.insight_id}>
              <button
                type="button"
                onClick={() => onOpenEvidence?.(ins)}
                style={{
                  width: '100%', textAlign: 'left', minHeight: 44,
                  background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 12,
                  padding: '8px 10px', cursor: 'pointer', fontFamily: 'var(--font-body)',
                }}
              >
                <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ins.title}</span>
                <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{t(`quadrant_${ins.quadrant}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
