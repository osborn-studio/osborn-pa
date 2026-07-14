'use client';
// components/strategic-radar/RadarHistory.jsx — bottom sections (design doc
// §5): quadrant migrations, recurring themes, GitHub inspiration, and
// rejected items. All derived from the current snapshot + history payloads;
// deeper GitHub-radar wiring lands in Phase D.

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { QUADRANT_KEYS } from './logic.js';

function flatInsights(current) {
  if (!current?.quadrants) return [];
  return QUADRANT_KEYS.flatMap((q) => current.quadrants[q] || []);
}

const SECTION = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '14px 16px',
};
const H = {
  margin: '0 0 10px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
};
const MUTED = { fontSize: 12, color: 'var(--text-dim)', margin: 0 };

export default function RadarHistory({ current, history }) {
  const t = useTranslations('strategicRadar');

  const insights = useMemo(() => flatInsights(current), [current]);
  const migrations = history?.migrations || [];

  const recurringThemes = useMemo(() => {
    const counts = {};
    for (const ins of insights) {
      for (const th of ins.themes || []) counts[th] = (counts[th] || 0) + 1;
    }
    return Object.entries(counts)
      .filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1]);
  }, [insights]);

  const githubInspiration = useMemo(() => {
    const cov = current?.source_coverage || {};
    return Object.entries(cov).filter(([k]) => /github/i.test(k));
  }, [current]);

  const rejected = useMemo(() => {
    const decisions = current?.decisions || {};
    return insights.filter((ins) => decisions[ins.insight_id]?.action === 'reject');
  }, [insights, current]);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14, marginTop: 16 }}>
      {/* migrations */}
      <section aria-label={t('migrationsTitle')} style={SECTION}>
        <h2 style={H}>{t('migrationsTitle')}</h2>
        {migrations.length === 0 ? (
          <p style={MUTED}>{t('migrationsEmpty')}</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {migrations.slice(0, 8).map((m, i) => (
              <li key={m.insight_id ? `${m.insight_id}-${i}` : i} style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                {m.title || m.insight_id}
                {m.from && m.to ? ` · ${t(`quadrant_${m.from}`)} → ${t(`quadrant_${m.to}`)}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* recurring themes */}
      <section aria-label={t('recurringThemesTitle')} style={SECTION}>
        <h2 style={H}>{t('recurringThemesTitle')}</h2>
        {recurringThemes.length === 0 ? (
          <p style={MUTED}>—</p>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {recurringThemes.map(([theme, n]) => (
              <span key={theme} style={{ fontSize: 12, color: 'var(--text-dim)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '3px 8px' }}>
                {theme} · {n}
              </span>
            ))}
          </div>
        )}
      </section>

      {/* GitHub inspiration */}
      <section aria-label={t('githubInspirationTitle')} style={SECTION}>
        <h2 style={H}>{t('githubInspirationTitle')}</h2>
        {githubInspiration.length === 0 ? (
          <p style={MUTED}>—</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {githubInspiration.map(([src, info]) => (
              <li key={src} style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                {src}{info && typeof info === 'object' && info.count != null ? ` · ${info.count}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* rejected items */}
      <section aria-label={t('rejectedTitle')} style={SECTION}>
        <h2 style={H}>{t('rejectedTitle')}</h2>
        {rejected.length === 0 ? (
          <p style={MUTED}>{t('rejectedEmpty')}</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {rejected.map((ins) => (
              <li key={ins.insight_id} style={{ fontSize: 12, color: 'var(--text-dim)' }}>{ins.title}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
