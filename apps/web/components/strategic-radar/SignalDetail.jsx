'use client';
// components/strategic-radar/SignalDetail.jsx — Task 12 (design doc §6).
// Detail panel for a selected signal. Renders:
//   • impact path (title, status, rationale, 置信度 / confidence)
//   • 支持证据 (supporting) / 反对证据 (opposing evidence)
//   • linked 目标 / 项目 / 投资
//   • 决策历史 (decisionHistory) + latest decision
//   • explicit action conversion — reuses the Task 11 actions endpoint
//     with { confirmed:true } so writes are idempotent, undoable and never
//     auto-trigger.

import { useState } from 'react';
import { useTranslations } from 'next-intl';

const PANEL = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '16px 18px',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  fontFamily: 'var(--font-body)',
  color: 'var(--text)',
};

const HEADING = {
  fontSize: 11,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  margin: 0,
};

const CHIP = {
  fontSize: 12,
  padding: '3px 10px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  background: 'rgba(255,255,255,0.03)',
};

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

const CTA_STYLE = {
  minHeight: 44,
  padding: '0 16px',
  fontSize: 13,
  fontWeight: 600,
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--primary)',
  background: 'rgba(255,255,255,0.05)',
  color: 'var(--primary)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const UNDO_STYLE = {
  ...CTA_STYLE,
  color: 'var(--text)',
  borderColor: 'var(--border-glow)',
};

export default function SignalDetail({ signal, onActionApplied }) {
  const t = useTranslations('strategicRadar');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null); // {status, actionId, undoToken, canonicalId}

  if (!signal) return null;

  const supporting = (signal.evidence || []).filter((e) => e.polarity === 'supporting');
  const opposing = (signal.evidence || []).filter((e) => e.polarity === 'opposing');

  async function convert() {
    if (!signal.recommendedAction) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/life-horizon/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decisionId: `strategic_radar::${signal.id}`,
          target: signal.recommendedAction.target,
          idempotencyKey: signal.recommendedAction.idempotencyKey,
          confirmed: true,
          payload: signal.recommendedAction.payload,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.message || t('signal_action_error'));
        return;
      }
      setResult(json);
      onActionApplied?.(signal.id, json);
    } catch (e) {
      setError(t('signal_action_error'));
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (!result?.actionId || !result?.undoToken) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/life-horizon/actions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionId: result.actionId,
          undoToken: result.undoToken,
        }),
      });
      if (!res.ok) {
        setError(t('signal_action_error'));
        return;
      }
      setResult(null);
    } catch (e) {
      setError(t('signal_action_error'));
    } finally {
      setBusy(false);
    }
  }

  const pct = Math.round((signal.confidence || 0) * 100);

  return (
    <aside aria-label={t('signal_detail_title')} style={PANEL}>
      <header>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
            {signal.title}
          </h2>
          <span style={{ ...CHIP, color: 'var(--primary)', borderColor: 'var(--primary)', fontWeight: 700 }}>
            {t(STATUS_KEY[signal.status])}
          </span>
        </div>
        {signal.rationale && (
          <p style={{ margin: '10px 0 0', fontSize: 13, lineHeight: 1.6, color: 'var(--text-dim)' }}>
            {signal.rationale}
          </p>
        )}
        <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>
          {t('confidence')} {pct}% · {t('signal_refresh_time')} {String(signal.updatedAt || '').slice(0, 10)}
        </p>
      </header>

      {/* Relations */}
      {signal.relations && signal.relations.length > 0 && (
        <section>
          <p style={HEADING}>{t('signal_relations')}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {signal.relations.map((rel) => (
              <span key={`${rel.kind}:${rel.id}`} style={CHIP} aria-label={t(RELATION_KEY[rel.kind])}>
                {t(RELATION_KEY[rel.kind])} · {rel.label}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Evidence — supporting + opposing */}
      <section>
        <p style={HEADING}>{t('signal_supporting_evidence')}</p>
        {supporting.length === 0 ? (
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>{t('signal_no_supporting')}</p>
        ) : (
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {supporting.map((ev) => (
              <li key={ev.signalId} style={{ fontSize: 12, color: 'var(--text-dim)', fontFamily: 'var(--font-mono, monospace)' }}>
                {ev.signalId}
              </li>
            ))}
          </ul>
        )}
        <p style={{ ...HEADING, marginTop: 10 }}>{t('signal_opposing_evidence')}</p>
        {opposing.length === 0 ? (
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>{t('signal_no_opposing')}</p>
        ) : (
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {opposing.map((ev) => (
              <li key={ev.signalId} style={{ fontSize: 12, color: 'var(--text-dim)', fontFamily: 'var(--font-mono, monospace)' }}>
                {ev.signalId}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Decision history */}
      <section>
        <p style={HEADING}>{t('signal_decision_history')}</p>
        {(!signal.decisionHistory || signal.decisionHistory.length === 0) ? (
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>{t('decisionState_none')}</p>
        ) : (
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {signal.decisionHistory.map((d, i) => (
              <li key={i} style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                {t(`action_${d.action}`)}
                {d.decided_at ? ` · ${String(d.decided_at).slice(0, 10)}` : ''}
                {d.reason ? ` — ${d.reason}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Explicit action conversion — reuses Task 11 actions endpoint */}
      {signal.recommendedAction && (
        <section>
          <p style={HEADING}>{t('signal_recommended_action')}</p>
          <p style={{ margin: '4px 0 8px', fontSize: 13, color: 'var(--text)' }}>
            {signal.recommendedAction.target === 'goal'
              ? t('convert_to_goal')
              : t('convert_to_schedule')} · {signal.recommendedAction.payload?.title}
          </p>
          {!result ? (
            <button type="button" onClick={convert} disabled={busy} style={{ ...CTA_STYLE, opacity: busy ? 0.6 : 1 }}>
              {signal.recommendedAction.target === 'goal' ? t('convert_to_goal') : t('convert_to_schedule')}
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--primary)' }}>
                ✓ {t('signal_action_success')} · {result.canonicalId}
              </p>
              <button type="button" onClick={undo} disabled={busy} style={{ ...UNDO_STYLE, opacity: busy ? 0.6 : 1 }}>
                {t('signal_action_undo')}
              </button>
            </div>
          )}
          {error && (
            <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--red, #ff5757)' }}>{error}</p>
          )}
        </section>
      )}
    </aside>
  );
}
