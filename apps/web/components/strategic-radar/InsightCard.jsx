'use client';
// components/strategic-radar/InsightCard.jsx — one insight (design doc §5).
// Shows title, quadrant, epistemic_status badge, confidence, rationale,
// evidence count, and (for hypotheses) validation_probe / trigger_condition /
// kill_condition. Exposes Accept / Observe / Reject / Archive:
//   • Accept / Archive  → immediate POST.
//   • Observe           → inline review_at date input; submit gated until set.
//   • Reject            → inline reason textarea; submit gated until non-empty.
// The submit gate mirrors the server validateDecision via canSubmitDecision.
// Accept additionally offers a "create PA goal" affordance that is a no-op
// stub (must NOT auto-create anything — Phase D; marked TODO).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { canSubmitDecision, evidenceCount, isHypothesis } from './logic.js';

const BADGE = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.04em',
  padding: '2px 7px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
};

const FIELD = {
  width: '100%',
  boxSizing: 'border-box',
  minHeight: 44,
  background: 'rgba(255,255,255,0.03)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)',
  color: 'var(--text)',
  fontSize: 13,
  padding: '8px 10px',
  fontFamily: 'var(--font-body)',
  outline: 'none',
};

function actionBtn(active) {
  return {
    minHeight: 44,
    padding: '0 12px',
    fontSize: 12,
    fontWeight: 600,
    borderRadius: 'var(--radius-md)',
    border: `1px solid ${active ? 'var(--primary)' : 'var(--border-glow)'}`,
    background: active ? 'var(--primary-glow, rgba(255,255,255,0.06))' : 'rgba(255,255,255,0.03)',
    color: active ? 'var(--primary)' : 'var(--text)',
    cursor: 'pointer',
    fontFamily: 'var(--font-body)',
  };
}

const ACTIONS = ['accept', 'observe', 'reject', 'archive'];
// Static i18n keys (greppable, resolvable by next-intl without interpolation).
const ACTION_KEY = {
  accept: 'action_accept',
  observe: 'action_observe',
  reject: 'action_reject',
  archive: 'action_archive',
};

export default function InsightCard({ insight, decision, hasCorpus, onDecided, onOpenEvidence }) {
  const t = useTranslations('strategicRadar');
  const [pendingAction, setPendingAction] = useState(null); // which action's form is open
  const [reason, setReason] = useState('');
  const [reviewAt, setReviewAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);

  const hypothesis = isHypothesis(insight);
  const evidence = evidenceCount(insight);
  const decidedAction = decision?.action || null;

  async function submit(action) {
    // accept/archive submit immediately; reject/observe go through the form.
    const payload = { insight_id: insight.insight_id, action };
    if (action === 'reject') payload.reason = reason.trim();
    if (action === 'observe') payload.review_at = reviewAt;
    if (!canSubmitDecision(action, { reason: payload.reason, review_at: payload.review_at })) return;
    setBusy(true);
    setErr(false);
    try {
      const res = await fetch('/api/strategic-radar/decisions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setPendingAction(null);
        setReason('');
        setReviewAt('');
        onDecided?.();
      } else {
        setErr(true);
      }
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  }

  function onActionClick(action) {
    if (action === 'accept' || action === 'archive') {
      submit(action);
    } else {
      // toggle the inline form for reject/observe
      setPendingAction((cur) => (cur === action ? null : action));
    }
  }

  const formValid =
    pendingAction === 'reject'
      ? canSubmitDecision('reject', { reason })
      : pendingAction === 'observe'
        ? canSubmitDecision('observe', { review_at: reviewAt })
        : false;

  return (
    <article
      style={{
        background: 'var(--bg-2, rgba(255,255,255,0.02))',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        padding: '12px 12px 10px',
        marginBottom: 10,
      }}
    >
      {/* title + badges */}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--text)', lineHeight: 1.4 }}>{insight.title}</h3>
        <span style={{ ...BADGE, flexShrink: 0 }} title={t('confidence')}>{Math.round((insight.confidence || 0) * 100)}%</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}>
        <span style={BADGE}>{t(`status_${insight.epistemic_status}`)}</span>
        <span style={BADGE}>{t(`classification_${insight.classification}`)}</span>
        {decidedAction && (
          <span style={{ ...BADGE, color: 'var(--primary)', borderColor: 'var(--primary)' }}>
            {t('decisionState')}: {t(`action_${decidedAction}`)}
          </span>
        )}
      </div>

      {/* 当前结论 — the current conclusion (§12.5), explicitly labelled */}
      <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5 }}>
        <span style={{ fontWeight: 600, color: 'var(--text)' }}>{t('currentConclusion')}: </span>
        {insight.rationale}
      </p>

      {/* hypothesis-only fields (design doc §2) */}
      {hypothesis && (
        <dl style={{ margin: '0 0 8px', fontSize: 11.5, color: 'var(--text-dim)' }}>
          {insight.validation_probe && (
            <div style={{ marginBottom: 3 }}><dt style={{ display: 'inline', fontWeight: 600 }}>{t('validationProbe')}: </dt><dd style={{ display: 'inline', margin: 0 }}>{insight.validation_probe}</dd></div>
          )}
          {insight.trigger_condition && (
            <div style={{ marginBottom: 3 }}><dt style={{ display: 'inline', fontWeight: 600 }}>{t('triggerCondition')}: </dt><dd style={{ display: 'inline', margin: 0 }}>{insight.trigger_condition}</dd></div>
          )}
          {insight.kill_condition && (
            <div><dt style={{ display: 'inline', fontWeight: 600 }}>{t('killCondition')}: </dt><dd style={{ display: 'inline', margin: 0 }}>{insight.kill_condition}</dd></div>
          )}
        </dl>
      )}

      {/* evidence count → opens the drawer; corpus chip → #corpus section.
          Per-insight corpus-link resolution is deferred (no new API surface
          this phase): the chip is a static anchor to the 语料 section, shown
          only when a baseline corpus overview exists. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => onOpenEvidence?.(insight)}
          style={{ ...BADGE, cursor: 'pointer', background: 'none', minHeight: 28 }}
        >
          {t('evidenceCount', { count: evidence })}
        </button>
        {hasCorpus && (
          <a
            href="#corpus"
            style={{ ...BADGE, textDecoration: 'none', minHeight: 28, display: 'inline-flex', alignItems: 'center', color: 'var(--primary)' }}
          >
            {t('corpusAnchor')} §
          </a>
        )}
      </div>

      {/* actions */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        {ACTIONS.map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => onActionClick(a)}
            disabled={busy}
            aria-pressed={decidedAction === a}
            style={actionBtn(decidedAction === a || pendingAction === a)}
          >
            {t(ACTION_KEY[a])}
          </button>
        ))}
      </div>

      {/* reject → reason; observe → review_at date (submit gated) */}
      {pendingAction === 'reject' && (
        <div style={{ marginTop: 8 }}>
          <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>{t('reason_label')}</label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('reason_placeholder')}
            rows={2}
            style={{ ...FIELD, resize: 'vertical' }}
          />
        </div>
      )}
      {pendingAction === 'observe' && (
        <div style={{ marginTop: 8 }}>
          <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>{t('review_at_label')}</label>
          <input type="date" value={reviewAt} onChange={(e) => setReviewAt(e.target.value)} style={FIELD} />
        </div>
      )}
      {(pendingAction === 'reject' || pendingAction === 'observe') && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => submit(pendingAction)}
            disabled={!formValid || busy}
            style={{ ...actionBtn(false), opacity: formValid && !busy ? 1 : 0.45, cursor: formValid && !busy ? 'pointer' : 'not-allowed', color: 'var(--primary)' }}
          >
            {t('submit')}
          </button>
          <button type="button" onClick={() => setPendingAction(null)} style={actionBtn(false)}>{t('cancel')}</button>
        </div>
      )}

      {/* accept → optional "create PA goal" affordance. Must NOT auto-create
          anything (Phase D). TODO: wire to /api/life/goals once designed. */}
      {decidedAction === 'accept' && (
        <a
          href="#"
          onClick={(e) => e.preventDefault()}
          title={t('createGoal_todo')}
          style={{ display: 'inline-block', marginTop: 8, fontSize: 11, color: 'var(--primary)', textDecoration: 'none', opacity: 0.7 }}
        >
          + {t('createGoal')}
        </a>
      )}

      {err && <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--red)' }}>{t('error_generic')}</p>}
    </article>
  );
}
