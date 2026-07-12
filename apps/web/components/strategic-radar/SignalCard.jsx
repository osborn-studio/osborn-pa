'use client';
// components/strategic-radar/SignalCard.jsx — Task 12 (design doc §6).
// Single signal in the impact-ordered list. Shows title, status badge,
// confidence percentage, relation chips (goal/project/investment) and the
// recommended action label. Selection is delegated to the parent so the
// SignalWorkspace can drive it from URL search params.

import { useTranslations } from 'next-intl';

const STATUS_COLOR = {
  high_impact: 'var(--primary)',
  needs_validation: 'var(--yellow, #f5c063)',
  watching: 'var(--text-dim)',
};

const CARD = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '14px 16px',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  width: '100%',
  textAlign: 'left',
  cursor: 'pointer',
  color: 'var(--text)',
  fontFamily: 'var(--font-body)',
};

const CHIP = {
  fontSize: 11,
  padding: '2px 8px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  background: 'rgba(255,255,255,0.03)',
};

function statusStyle(status) {
  const color = STATUS_COLOR[status] || 'var(--text-dim)';
  return {
    ...CHIP,
    color,
    borderColor: color,
    letterSpacing: '0.04em',
    fontWeight: 700,
  };
}

const RELATION_KEY = {
  goal: 'relation_goal',
  project: 'relation_project',
  investment: 'relation_investment',
};

const STATUS_KEY = {
  high_impact: 'signal_status_high_impact',
  needs_validation: 'signal_status_needs_validation',
  watching: 'signal_status_watching',
};

export default function SignalCard({ signal, selected, onSelect }) {
  const t = useTranslations('strategicRadar');
  const pct = Math.round((signal.confidence || 0) * 100);
  return (
    <button
      type="button"
      onClick={() => onSelect?.(signal.id)}
      aria-pressed={selected}
      style={{
        ...CARD,
        borderColor: selected ? 'var(--primary)' : 'var(--border-glow)',
        boxShadow: selected ? '0 0 0 1px var(--primary)' : 'none',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{signal.title}</h3>
        <span style={statusStyle(signal.status)}>{t(STATUS_KEY[signal.status])}</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 12, color: 'var(--text-dim)' }}>
        <span style={CHIP} aria-label={t('confidence')}>{t('confidence')} {pct}%</span>
        {(signal.relations || []).slice(0, 4).map((rel) => (
          <span key={`${rel.kind}:${rel.id}`} style={CHIP} aria-label={t(RELATION_KEY[rel.kind])}>
            {t(RELATION_KEY[rel.kind])} · {rel.label}
          </span>
        ))}
        {signal.relations && signal.relations.length > 4 && (
          <span style={CHIP}>+{signal.relations.length - 4}</span>
        )}
      </div>
      {signal.recommendedAction && (
        <div style={{ fontSize: 12, color: 'var(--primary)' }}>
          → {signal.recommendedAction.label}
        </div>
      )}
    </button>
  );
}
