'use client';
// components/today/DecisionCard.jsx — Task 9 + Task 11 (plan §Task 9,
// §Task 11; design context §6.1, design doc §2, §10). Renders a single
// AI-generated daily decision from the shared @osborn-pa/life-horizon
// domain: category chip, title, direct action sentence, 依据 evidence
// line, 置信度 pill + 数据完整度 ratio, and the four canonical action
// buttons (加入今日目标 / 加入日程 / 已执行 / 忽略).
//
// Task 11 additions:
//   • onUndo(decision) — hides the primary/secondary buttons and shows
//     an "撤销" chip after a reversible action succeeds. The parent
//     performs the DELETE through the canonical goal/schedule services.
//   • actionResult — { status, target, message } per suggestion. Drives
//     the success banner, the retryable-error banner, and the Undo
//     affordance. Held by the parent so idempotency keys survive the
//     round-trip.
//
// Props: { decision, onAddGoal, onAddSchedule, onFeedback, onUndo,
//          busyAction, actionResult }.
//   • decision.category / title / action / why / evidence / confidence /
//     suggestedTarget map directly to the domain schema.
//   • busyAction === decision-id gates the whole action row so we never
//     double-fire an idempotent write while the confirm dialog is open.
//
// Styling is limited to the JARVIS tokens documented in
// docs/design/stitch/life-horizon-today/DESIGN_CONTEXT.md §2 — no purple,
// no gradients, no wellness gamification.

const CARD = {
  background: 'var(--bg-2)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  padding: '14px 16px',
  marginBottom: 12,
};

const CATEGORY_CHIP = {
  display: 'inline-block',
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--primary)',
  background: 'var(--primary-glow, rgba(78,205,196,0.15))',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  padding: '2px 8px',
  fontFamily: 'var(--font-mono, monospace)',
};

const TITLE = {
  margin: '10px 0 6px',
  fontSize: 15,
  fontWeight: 700,
  color: 'var(--text)',
  fontFamily: 'var(--font-display)',
};

const ACTION_LINE = {
  margin: '0 0 10px',
  fontSize: 13.5,
  color: 'var(--text)',
  lineHeight: 1.55,
};

const EVIDENCE = {
  margin: '0 0 6px',
  fontSize: 12,
  color: 'var(--text-muted, #7a8899)',
  lineHeight: 1.5,
};

const META_ROW = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  marginBottom: 12,
  flexWrap: 'wrap',
};

const CONFIDENCE_PILL = {
  fontSize: 11,
  fontFamily: 'var(--font-mono, monospace)',
  color: 'var(--primary)',
  background: 'rgba(78,205,196,0.10)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  padding: '2px 8px',
};

const COMPLETENESS = {
  fontSize: 11,
  fontFamily: 'var(--font-mono, monospace)',
  color: 'var(--text-dim)',
};

const ACTION_ROW = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
};

function buttonStyle(kind, busy) {
  const base = {
    padding: '7px 12px',
    fontSize: 12.5,
    fontWeight: 600,
    borderRadius: 'var(--radius-md)',
    fontFamily: 'var(--font-body)',
    cursor: busy ? 'not-allowed' : 'pointer',
    opacity: busy ? 0.55 : 1,
    transition: 'background 120ms ease, color 120ms ease',
  };
  if (kind === 'primary') {
    return { ...base, background: 'var(--primary-glow, rgba(78,205,196,0.15))', color: 'var(--primary)', border: '1px solid var(--primary)' };
  }
  if (kind === 'secondary') {
    return { ...base, background: 'var(--bg-3)', color: 'var(--text)', border: '1px solid var(--border-glow)' };
  }
  return { ...base, background: 'transparent', color: 'var(--text-muted, #7a8899)', border: '1px solid var(--border)' };
}

function describeEvidence(evidence) {
  if (!Array.isArray(evidence) || evidence.length === 0) return '依据有限：暂无可展示的信号。';
  const parts = [];
  for (const item of evidence) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'data' && item.key) {
      parts.push(`${item.key}`);
    } else if (item.kind === 'rule' && item.protocol) {
      parts.push(item.detail || item.protocol);
    } else if (item.kind === 'context' && item.source) {
      parts.push(item.source);
    } else if (item.kind === 'fallback' && item.reason) {
      parts.push(`降级依据：${item.reason}`);
    }
    if (parts.length >= 3) break;
  }
  return parts.length > 0 ? parts.join(' · ') : '依据有限：暂无可展示的信号。';
}

function formatConfidence(confidence) {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return '—';
  const pct = Math.round(Math.max(0, Math.min(1, confidence)) * 100);
  return `${pct}%`;
}

const STATUS_BANNER = {
  fontSize: 12,
  fontFamily: 'var(--font-mono, monospace)',
  padding: '6px 10px',
  borderRadius: 'var(--radius-sm)',
  marginBottom: 10,
  border: '1px solid var(--border-glow)',
};

const STATUS_SUCCESS = {
  ...STATUS_BANNER,
  color: 'var(--primary)',
  background: 'var(--primary-glow, rgba(78,205,196,0.10))',
};

const STATUS_ERROR = {
  ...STATUS_BANNER,
  color: 'var(--accent, #e8a87c)',
  background: 'rgba(232,168,124,0.10)',
};

function successCopyFor(target) {
  if (target === 'goal') return '已加入今日目标';
  if (target === 'schedule') return '已加入今日日程';
  return '已保存';
}

export default function DecisionCard({
  decision,
  onAddGoal,
  onAddSchedule,
  onFeedback,
  onUndo,
  busyAction,
  actionResult,
  feedbackLabel,
}) {
  if (!decision || typeof decision !== 'object') return null;
  const id = decision.category || decision.title || 'decision';
  const busy = busyAction === id || busyAction === decision.category;
  const evidenceText = describeEvidence(decision.evidence);
  const confidenceText = formatConfidence(decision.confidence);
  const status = actionResult && typeof actionResult === 'object' ? actionResult.status : null;
  const target = actionResult && typeof actionResult === 'object' ? actionResult.target : null;
  const hasSuccessfulAction = status === 'created' || status === 'duplicate';
  const hasErroredAction = status === 'error';

  const call = (handler, kind) => {
    if (busy || typeof handler !== 'function') return;
    handler(decision, kind);
  };

  return (
    <article style={CARD} aria-label={decision.title || '每日决策'} data-category={decision.category || ''}>
      <span style={CATEGORY_CHIP}>{decision.category || 'decision'}</span>
      <h3 style={TITLE}>{decision.title || '每日决策'}</h3>
      <p style={ACTION_LINE}>{decision.action || decision.why || '暂无建议动作。'}</p>
      <p style={EVIDENCE}>
        <span style={{ color: 'var(--accent, #e8a87c)', fontWeight: 700, marginRight: 4 }}>依据</span>
        {evidenceText}
      </p>
      <div style={META_ROW}>
        <span style={CONFIDENCE_PILL} aria-label={`置信度 ${confidenceText}`}>置信度 {confidenceText}</span>
        {decision.why ? (
          <span style={COMPLETENESS} aria-label="决策原因">{decision.why}</span>
        ) : null}
      </div>
      {hasSuccessfulAction ? (
        <div style={STATUS_SUCCESS} role="status" aria-live="polite">
          {successCopyFor(target)}
          {actionResult && actionResult.canonicalId ? ` · #${String(actionResult.canonicalId).slice(0, 6)}` : ''}
        </div>
      ) : null}
      {hasErroredAction ? (
        <div style={STATUS_ERROR} role="alert" aria-live="assertive">
          写入失败{actionResult && actionResult.retryable ? '，可重试' : ''}
          {actionResult && actionResult.message ? ` · ${actionResult.message}` : ''}
        </div>
      ) : null}
      <div style={ACTION_ROW}>
        {hasSuccessfulAction ? (
          <button
            type="button"
            style={buttonStyle('primary', busy)}
            onClick={() => call(onUndo, 'undo')}
            disabled={busy}
            aria-label={`撤销：${decision.title || decision.category || 'decision'}`}
            title="撤销刚创建的目标或日程"
          >
            撤销
          </button>
        ) : (
          <>
            <button
              type="button"
              style={buttonStyle('primary', busy)}
              onClick={() => call(onAddGoal, 'add_goal')}
              disabled={busy}
              aria-label={`加入今日目标：${decision.title || decision.category || 'decision'}`}
              title="加入今日目标"
            >
              加入今日目标
            </button>
            <button
              type="button"
              style={buttonStyle('secondary', busy)}
              onClick={() => call(onAddSchedule, 'add_schedule')}
              disabled={busy}
              aria-label={`加入日程：${decision.title || decision.category || 'decision'}`}
              title="加入日程"
            >
              加入日程
            </button>
          </>
        )}
        {feedbackLabel && <p role="status">{feedbackLabel}</p>}
        <button
          type="button"
          style={buttonStyle('ghost', busy || !onFeedback)}
          onClick={() => call(onFeedback, 'executed')}
          disabled={busy || !onFeedback}
          aria-label={`已执行：${decision.title || decision.category || 'decision'}`}
          title="标记已执行"
        >
          已执行
        </button>
        <button
          type="button"
          style={buttonStyle('ghost', busy || !onFeedback)}
          onClick={() => call(onFeedback, 'skip')}
          disabled={busy || !onFeedback}
          aria-label={`忽略：${decision.title || decision.category || 'decision'}`}
          title="忽略此建议"
        >
          忽略
        </button>
      </div>
    </article>
  );
}
