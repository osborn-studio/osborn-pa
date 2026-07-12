'use client';
// components/today/DecisionCard.jsx — Task 9 (plan §Task 9; design context
// §6.1). Renders a single AI-generated daily decision from the shared
// @osborn-pa/life-horizon domain: category chip, title, direct action
// sentence, 依据 evidence line, 置信度 pill + 数据完整度 ratio, and the
// four canonical action buttons (加入今日目标 / 加入日程 / 已执行 / 忽略).
//
// Props: { decision, onAddGoal, onAddSchedule, onFeedback, busyAction }.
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

export default function DecisionCard({ decision, onAddGoal, onAddSchedule, onFeedback, busyAction }) {
  if (!decision || typeof decision !== 'object') return null;
  const id = decision.category || decision.title || 'decision';
  const busy = busyAction === id || busyAction === decision.category;
  const evidenceText = describeEvidence(decision.evidence);
  const confidenceText = formatConfidence(decision.confidence);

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
      <div style={ACTION_ROW}>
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
        <button
          type="button"
          style={buttonStyle('ghost', busy)}
          onClick={() => call(onFeedback, 'executed')}
          disabled={busy}
          aria-label={`已执行：${decision.title || decision.category || 'decision'}`}
          title="标记已执行"
        >
          已执行
        </button>
        <button
          type="button"
          style={buttonStyle('ghost', busy)}
          onClick={() => call(onFeedback, 'skip')}
          disabled={busy}
          aria-label={`忽略：${decision.title || decision.category || 'decision'}`}
          title="忽略此建议"
        >
          忽略
        </button>
      </div>
    </article>
  );
}
