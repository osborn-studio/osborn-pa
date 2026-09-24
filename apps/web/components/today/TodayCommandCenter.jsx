'use client';
// components/today/TodayCommandCenter.jsx — Task 9 + Task 11 (plan
// §Task 9, §Task 11, CTO Amendment #3; design context §3.1, §4, §5.1,
// §6, §7; design doc §2, §10).
//
// Stable AI 今日简报. Fixed section order — no time-of-day reordering:
//   1. 今日一件事 (focus)
//   2. AI 今日决策 (four category DecisionCards)
//   3. 知识简报 (reuses KnowledgeBriefing)
//   4. 建议依据 (TodayEvidencePanel)
//   5. 今日日程摘要 (summary line + link to /workspace)
//   6. 今日反馈 (four-button strip + /review + /strategic-radar footer)
//
// Data flow: POST /api/life-horizon/daily-decision on mount → domain
// buildDailyDecision + toCloudSummary. On fetch failure we keep showing
// the last successful brief with a retry button. `/today` never embeds
// full calendar operations — schedule shows counts and a link to
// /workspace only.
//
// Task 11 — reversible actions:
// Each 加入今日目标 / 加入日程 click POSTs to
// /api/life-horizon/actions with { confirmed: true } and a deterministic
// idempotencyKey `${date}::${category}::${target}`. The response
// { status, actionId, undoToken, canonicalId } is stored per decision so
// duplicate clicks are naturally idempotent and the DecisionCard can
// show "撤销". Undo DELETEs the same route, which routes through the
// canonical goal/schedule services — never Notion or browser storage.

import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { getTZ } from '../lib';
import { localDateISO } from '../../lib/i18n/timezone.js';
import { createFeedbackClient } from '../../lib/life-horizon-feedback-client.js';
import KnowledgeBriefing from '../KnowledgeBriefing';
import DecisionCard from './DecisionCard';
import TodayEvidencePanel from './TodayEvidencePanel';

const INBOX_TOKEN = process.env.NEXT_PUBLIC_INBOX_TOKEN;

const CANONICAL_CATEGORIES = ['work_focus', 'training_recovery', 'nutrition_metabolic', 'sleep_evening'];

const PAGE = {
  minHeight: '100dvh',
  padding: '24px clamp(14px, 3vw, 32px) calc(96px + env(safe-area-inset-bottom, 0px))',
  color: 'var(--text)',
};

const CONTAINER = {
  maxWidth: 1200,
  margin: '0 auto',
};

const HEADER = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 16,
  flexWrap: 'wrap',
  marginBottom: 20,
};

const H1 = {
  margin: 0,
  fontSize: 22,
  fontWeight: 700,
  color: 'var(--text)',
  fontFamily: 'var(--font-display)',
  letterSpacing: '0.02em',
};

const META = {
  margin: 0,
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

const CARD = {
  background: 'var(--glass, rgba(13,20,32,0.85))',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '16px 18px',
  marginBottom: 14,
};

const CARD_TITLE = {
  margin: '0 0 12px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-body)',
};

const FOCUS_CARD = {
  ...CARD,
  background: 'var(--bg-2)',
  padding: '20px 20px 18px',
};

const FOCUS_TITLE = {
  margin: '4px 0 6px',
  fontSize: 18,
  fontWeight: 700,
  color: 'var(--text)',
  fontFamily: 'var(--font-display)',
};

const BANNER = {
  background: 'rgba(78,205,196,0.08)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  padding: '10px 14px',
  marginBottom: 12,
  fontSize: 13,
  color: 'var(--text)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
};

const RETRY_BUTTON = {
  padding: '6px 12px',
  fontSize: 12.5,
  fontWeight: 600,
  border: '1px solid var(--primary)',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--primary)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const LINK = {
  fontSize: 12.5,
  color: 'var(--primary)',
  textDecoration: 'none',
};

const FEEDBACK_BUTTON_ROW = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
  marginBottom: 12,
};

const FEEDBACK_BUTTON = {
  padding: '7px 14px',
  fontSize: 12.5,
  fontWeight: 600,
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--bg-3)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const FEEDBACK_FOOTER = {
  display: 'flex',
  gap: 16,
  alignItems: 'center',
  paddingTop: 8,
  borderTop: '1px solid var(--border)',
  flexWrap: 'wrap',
};

// Two-column desktop, single-column mobile; the same six sections stay
// in the same fixed order regardless of viewport. We inject a scoped
// style block so we can honour @media without a Tailwind dependency.
const RESPONSIVE_CSS = `
@media (max-width: 900px) {
  .today-command-center-grid {
    grid-template-columns: 1fr !important;
  }
  .today-command-center-grid > div {
    min-width: 0;
  }
}
`;

function normalizeDecisions(list) {
  if (!Array.isArray(list)) return [];
  const byCategory = new Map();
  for (const decision of list) {
    if (decision && typeof decision === 'object' && typeof decision.category === 'string') {
      byCategory.set(decision.category, decision);
    }
  }
  const ordered = [];
  for (const category of CANONICAL_CATEGORIES) {
    if (byCategory.has(category)) ordered.push(byCategory.get(category));
  }
  for (const decision of list) {
    if (decision && typeof decision === 'object' && !CANONICAL_CATEGORIES.includes(decision.category)) {
      ordered.push(decision);
    }
  }
  return ordered;
}

function formatFocusTitle(decision) {
  const topFocus = decision && decision.topFocus;
  if (typeof topFocus === 'string' && topFocus.length > 0) return topFocus;
  if (topFocus && typeof topFocus === 'object' && typeof topFocus.title === 'string' && topFocus.title.length > 0) {
    return topFocus.title;
  }
  return null;
}

function formatKnowledgeBrief(decision) {
  const brief = decision && decision.knowledgeBrief;
  if (typeof brief === 'string' && brief.length > 0) return brief;
  if (brief && typeof brief === 'object') {
    if (typeof brief.title === 'string' && brief.title.length > 0) return brief.title;
    if (typeof brief.excerpt === 'string' && brief.excerpt.length > 0) return brief.excerpt;
  }
  return null;
}

function scheduleSummaryLine(decision) {
  const summary = decision && decision.scheduleSummary;
  if (!summary || typeof summary !== 'object') return '暂无日程信号。';
  const events = typeof summary.eventCount === 'number' ? summary.eventCount : Array.isArray(summary.blocks) ? summary.blocks.length : 0;
  const focus = typeof summary.focusMinutes === 'number' ? summary.focusMinutes : null;
  const conflicts = typeof summary.conflicts === 'number' ? summary.conflicts : 0;
  const parts = [`${events} 个事件`];
  if (focus != null) parts.push(`可用专注 ${focus} 分钟`);
  if (conflicts > 0) parts.push(`${conflicts} 处冲突`);
  return parts.join(' · ');
}

export default function TodayCommandCenter() {
  const t = useTranslations('today');
  const today = localDateISO(getTZ());
  const tz = getTZ();

  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [decision, setDecision] = useState(null);
  const [lastSuccessful, setLastSuccessful] = useState(null);
  const [lastSuccessfulAt, setLastSuccessfulAt] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  const feedbackClient = useRef(null);
  if (!feedbackClient.current) feedbackClient.current = createFeedbackClient();
  const generationRequest = useRef(null);
  const generationStorageKey=useRef(null);
  const [confirmFeedbackClear,setConfirmFeedbackClear]=useState(false);
  const [decisionFeedback,setDecisionFeedback]=useState({});
  const [decisionFeedbackStatus,setDecisionFeedbackStatus]=useState({});
  const [feedbackEnabled, setFeedbackEnabled] = useState(false);
  const [feedbackState, setFeedbackState] = useState('idle');
  const [feedbackAt, setFeedbackAt] = useState(null);
  const [feedbackChoice, setFeedbackChoice] = useState(null);
  // Task 11: per-decision reversible action state, keyed by decision
  // category. Shape: { status, target, actionId, undoToken, canonicalId,
  // retryable, message }.
  const [actionResults, setActionResults] = useState({});

  const fetchDecision = useCallback(async (fresh = false) => {
    setStatus('loading');
    setErrorMessage(null);
    setFeedbackEnabled(false);
    setFeedbackChoice(null); setFeedbackAt(null); setDecisionFeedback({});setDecisionFeedbackStatus({}); setFeedbackState('idle');
    try {
      const context=await feedbackClient.current.state();
      const generationKey=`pa:lh-generation:${context.ownerScope}:${context.epoch}:${today}:${tz}`;
      generationStorageKey.current=generationKey;
      if(fresh===true)generationRequest.current=null;
      if(!generationRequest.current && fresh!==true)try{
        const cached=JSON.parse(sessionStorage.getItem(generationKey));
        if(cached && Date.parse(context.serverNow)-Date.parse(cached.issuedAt)<86400000)generationRequest.current=cached;
      }catch{}
      generationRequest.current ||= {generationId: crypto.randomUUID(), issuedAt: context.serverNow, date: today, timezone: tz};
      try{sessionStorage.setItem(generationKey,JSON.stringify(generationRequest.current));}catch{}
      const payload = await feedbackClient.current.generate(generationRequest.current);
      generationRequest.current = null;
      setDecision(payload); setLastSuccessful(payload); setLastSuccessfulAt(payload.generatedAt); setStatus('ready'); setFeedbackEnabled(true);
      try {
      const prior = await feedbackClient.current.read({kind:'daily',date:today,timezone:tz});
      setFeedbackChoice(prior.value); setFeedbackAt(prior.receivedAt);
      const restored=await Promise.all(payload.decisions.filter(d=>d.decisionId).map(async d=>[d.decisionId,(await feedbackClient.current.read({kind:'decision',decisionId:d.decisionId,category:d.category})).value]));
      setDecisionFeedback(Object.fromEntries(restored));
      } catch { setFeedbackState('read_unavailable'); }
      return;
    } catch {
      // Suggestions remain readable when persistence is disabled. Never send feedback to the v1 echo route.
      setFeedbackEnabled(false);
    }
    try {
      const res = await fetch('/api/life-horizon/daily-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          date: today,
          timezone: tz,
          now: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        throw new Error(detail && detail.error ? detail.error : `HTTP ${res.status}`);
      }
      const payload = await res.json();
      setDecision(payload);
      setLastSuccessful(payload);
      setLastSuccessfulAt(payload && payload.generatedAt ? payload.generatedAt : new Date().toISOString());
      setStatus('ready');
    } catch (err) {
      setErrorMessage(err && err.message ? err.message : '未知错误');
      setStatus('error');
    }
  }, [today, tz]);

  useEffect(() => {
    fetchDecision();
  }, [fetchDecision]);

  const activeDecision = decision || lastSuccessful;
  const isLastSuccessful = status === 'error' && lastSuccessful != null;

  const decisions = useMemo(
    () => normalizeDecisions(activeDecision && activeDecision.decisions),
    [activeDecision],
  );

  const focusTitle = useMemo(() => formatFocusTitle(activeDecision), [activeDecision]);
  const knowledgeBriefLine = useMemo(() => formatKnowledgeBrief(activeDecision), [activeDecision]);
  const scheduleLine = useMemo(() => scheduleSummaryLine(activeDecision), [activeDecision]);

  // Task 11 — build the goal/schedule payload from the domain decision.
  // We only send fields the canonical services already accept; the actions
  // route rejects anything else at the boundary.
  const buildGoalPayload = useCallback((d) => {
    const text = (d && (d.suggestedTarget?.text || d.action || d.title)) || '';
    return {
      text: String(text).slice(0, 240),
      column: 'today',
      note: typeof d?.why === 'string' ? d.why.slice(0, 500) : undefined,
      source: 'life-horizon-today',
    };
  }, []);

  const buildSchedulePayload = useCallback((d) => {
    const title = (d && (d.suggestedTarget?.title || d.title)) || '';
    return {
      title: String(title).slice(0, 240),
      date: today,
      timeStart: d?.suggestedTarget?.timeStart || null,
      timeEnd: d?.suggestedTarget?.timeEnd || null,
      category: d?.category || null,
      timezone: tz,
      notes: typeof d?.why === 'string' ? d.why.slice(0, 500) : undefined,
      source: 'life-horizon-today',
    };
  }, [today, tz]);

  const runReversibleAction = useCallback(async (d, target) => {
    if (!d) return;
    const decisionId = d.category || d.title || 'decision';
    // Deterministic idempotencyKey per (date × category × target). A
    // duplicate click within the same day is a natural no-op — the actions
    // service returns { status: 'duplicate', ... } with the same actionId.
    const idempotencyKey = `${today}::${decisionId}::${target}`;
    const payload = target === 'goal' ? buildGoalPayload(d) : buildSchedulePayload(d);
    setBusyAction(decisionId);
    try {
      const res = await fetch('/api/life-horizon/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          decisionId,
          target,
          idempotencyKey,
          confirmed: true,
          payload,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionResults((prev) => ({
          ...prev,
          [decisionId]: {
            status: 'error',
            target,
            retryable: body?.retryable !== false,
            message: body?.message || `HTTP ${res.status}`,
          },
        }));
        return;
      }
      setActionResults((prev) => ({
        ...prev,
        [decisionId]: {
          status: body.status || 'created',
          target,
          actionId: body.actionId,
          undoToken: body.undoToken,
          canonicalId: body.canonicalId,
        },
      }));
    } catch (err) {
      setActionResults((prev) => ({
        ...prev,
        [decisionId]: {
          status: 'error',
          target,
          retryable: true,
          message: err?.message || 'network error',
        },
      }));
    } finally {
      setBusyAction(null);
    }
  }, [buildGoalPayload, buildSchedulePayload, today]);

  const handleAddGoal = useCallback((d) => runReversibleAction(d, 'goal'), [runReversibleAction]);
  const handleAddSchedule = useCallback((d) => runReversibleAction(d, 'schedule'), [runReversibleAction]);

  const handleUndo = useCallback(async (d) => {
    if (!d) return;
    const decisionId = d.category || d.title || 'decision';
    const stored = actionResults[decisionId];
    if (!stored || !stored.actionId || !stored.undoToken) return;
    setBusyAction(decisionId);
    try {
      const res = await fetch('/api/life-horizon/actions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ actionId: stored.actionId, undoToken: stored.undoToken }),
      });
      if (res.ok) {
        setActionResults((prev) => {
          const next = { ...prev };
          delete next[decisionId];
          return next;
        });
      } else {
        const body = await res.json().catch(() => ({}));
        setActionResults((prev) => ({
          ...prev,
          [decisionId]: {
            ...stored,
            status: 'error',
            retryable: body?.retryable !== false,
            message: body?.message || `HTTP ${res.status}`,
          },
        }));
      }
    } catch (err) {
      setActionResults((prev) => ({
        ...prev,
        [decisionId]: {
          ...stored,
          status: 'error',
          retryable: true,
          message: err?.message || 'network error',
        },
      }));
    } finally {
      setBusyAction(null);
    }
  }, [actionResults]);

  const handleDecisionFeedback = useCallback(async (d, kind) => {
    if (!feedbackEnabled || !d?.decisionId || busyAction) return;
    setBusyAction(d.category); setDecisionFeedbackStatus(v=>({...v,[d.decisionId]:'saving'}));
    try {
      await feedbackClient.current.submit({kind:'decision',decisionId:d.decisionId,category:d.category},kind==='skip'?'skipped':kind);
      setDecisionFeedback(values=>({...values,[d.decisionId]:kind==='skip'?'skipped':kind}));
      setDecisionFeedbackStatus(v=>({...v,[d.decisionId]:'saved'}));
    } catch(e) { setDecisionFeedbackStatus(v=>({...v,[d.decisionId]:e.status===409?'conflict':e.message==='retry_pending_action_first'?'retry_pending':'error'})); }
    finally { setBusyAction(null); }
  }, [feedbackEnabled,busyAction]);

  const submitFeedback = useCallback(async (choice) => {
    if (!feedbackEnabled || feedbackState === 'saving') return;
    setFeedbackState('saving');
    try {
      const receipt=await feedbackClient.current.submit({kind:'daily',date:today,timezone:tz},choice);
      setFeedbackChoice(choice); setFeedbackAt(receipt.receivedAt); setFeedbackState('saved');
    } catch(e) { setFeedbackState(e.status===409?'conflict':e.message==='retry_pending_action_first'?'retry_pending':'error'); }
  }, [feedbackEnabled,feedbackState,today,tz]);

  const clearFeedback = async () => {
    setFeedbackState('saving');
    try {
      await feedbackClient.current.clear();
      try{sessionStorage.removeItem(generationStorageKey.current);}catch{}
      generationRequest.current=null;setDecision(null);setLastSuccessful(null);setLastSuccessfulAt(null);
      setFeedbackEnabled(false);setFeedbackChoice(null);setFeedbackAt(null);setDecisionFeedback({});setDecisionFeedbackStatus({});setConfirmFeedbackClear(false);setFeedbackState('cleared');
    } catch {setFeedbackState('error');}
  };

  const generatedLabel = lastSuccessfulAt
    ? new Date(lastSuccessfulAt).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit', month: '2-digit', day: '2-digit' })
    : '尚无成功记录';

  return (
    <div style={PAGE}>
      <style>{RESPONSIVE_CSS}</style>
      <div style={CONTAINER}>
        <header style={HEADER}>
          <div>
            <h1 style={H1}>今日简报</h1>
            <p style={META}>{today}</p>
          </div>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <a href="/today/health" style={LINK} aria-label="打开 Life Horizon 健康工作区">
              打开健康工作区 →
            </a>
            <a href="/workspace" style={LINK} aria-label="打开 Workspace">
              打开 Workspace →
            </a>
          </div>
        </header>

        {status === 'loading' ? (
          <div style={BANNER} role="status" aria-live="polite">
            <span>正在生成今日简报…</span>
          </div>
        ) : null}

        {status === 'error' ? (
          <div style={BANNER} role="status" aria-live="polite">
            <span>
              简报生成失败{lastSuccessful ? `，展示上次成功结果（${generatedLabel}）` : ''}
              {errorMessage ? ` · ${errorMessage}` : ''}
            </span>
            <button
              type="button"
              style={RETRY_BUTTON}
              onClick={() => fetchDecision(true)}
              aria-label="重新生成今日简报"
              title="重新生成今日简报"
            >
              重试
            </button>
          </div>
        ) : null}

        <div
          className="today-command-center-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: '2fr 1fr',
            gap: 24,
            alignItems: 'start',
          }}
        >
          {/* Primary column */}
          <div>
            {/* 1. 今日一件事 */}
            <section style={FOCUS_CARD} aria-label="今日一件事">
              <h2 style={CARD_TITLE}>今日一件事</h2>
              {focusTitle ? (
                <>
                  <p style={FOCUS_TITLE}>{focusTitle}</p>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted, #7a8899)' }}>
                    为最重要的一件事预留一段不被打断的深度工作时段。
                  </p>
                </>
              ) : (
                <div>
                  <p style={{ margin: '4px 0 12px', fontSize: 14, color: 'var(--text-muted, #7a8899)' }}>
                    尚未设置今日目标，去 Workspace 选择一个焦点。
                  </p>
                  <a
                    href="/workspace?view=priority"
                    style={{ ...LINK, display: 'inline-block', padding: '6px 12px', border: '1px solid var(--primary)', borderRadius: 'var(--radius-sm)' }}
                    aria-label="去 Workspace 选择今日焦点"
                  >
                    去 Workspace 选择焦点 →
                  </a>
                  <div style={{ marginTop: 8 }}>
                    <a href="/goal" style={LINK} aria-label="打开目标板">打开目标板 →</a>
                  </div>
                </div>
              )}
            </section>

            {/* 2. AI 今日决策 */}
            <section style={{ ...CARD, background: 'var(--bg-1, #0d1420)' }} aria-label="AI 今日决策">
              <h2 style={CARD_TITLE}>AI 今日决策</h2>
              {decisions.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted, #7a8899)' }}>
                  今日决策尚未生成。
                </p>
              ) : (
                decisions.map((d) => (
                  <DecisionCard
                    key={d.category || d.title}
                    decision={d}
                    onAddGoal={handleAddGoal}
                    onAddSchedule={handleAddSchedule}
                    onFeedback={feedbackEnabled && d.decisionId ? handleDecisionFeedback : undefined}
                    onUndo={handleUndo}
                    busyAction={busyAction}
                    feedbackLabel={decisionFeedbackStatus[d.decisionId] && decisionFeedbackStatus[d.decisionId]!=='saved' ? t(`feedback_${decisionFeedbackStatus[d.decisionId]}`) : decisionFeedback[d.decisionId] ? t(`decisionFeedback_${decisionFeedback[d.decisionId]}`) : null}
                    actionResult={actionResults[d.category || d.title]}
                  />
                ))
              )}
            </section>

            {/* 3. 知识简报 */}
            <section style={CARD} aria-label="知识简报">
              <h2 style={CARD_TITLE}>知识简报</h2>
              {knowledgeBriefLine ? (
                <p style={{ margin: '0 0 10px', fontSize: 13.5, color: 'var(--text)' }}>{knowledgeBriefLine}</p>
              ) : null}
              {INBOX_TOKEN ? (
                <KnowledgeBriefing mode="morning" inboxToken={INBOX_TOKEN} />
              ) : (
                <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>
                  未配置知识简报 token，先专注今日焦点。
                </p>
              )}
            </section>
          </div>

          {/* Secondary column */}
          <div>
            {/* 4. 建议依据 */}
            <TodayEvidencePanel
              decision={activeDecision}
              lastSuccessfulAt={lastSuccessfulAt}
              knowledgeMatchCount={activeDecision && Array.isArray(activeDecision.knowledgeCandidates) ? activeDecision.knowledgeCandidates.length : null}
              isLastSuccessful={isLastSuccessful}
            />

            {/* 5. 今日日程摘要 */}
            <section style={CARD} aria-label="今日日程摘要">
              <h2 style={CARD_TITLE}>今日日程摘要</h2>
              <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text)' }}>{scheduleLine}</p>
              <a href="/workspace" style={LINK} aria-label="打开 Workspace 查看完整日程">
                {t('viewCalendar', { defaultMessage: '查看完整日程' })} →
              </a>
            </section>

            {/* 6. 今日反馈 */}
            <section style={CARD} aria-label="今日反馈">
              <h2 style={CARD_TITLE}>今日反馈</h2>
              <div style={FEEDBACK_BUTTON_ROW} role="group" aria-label="今日反馈选项">
                {[
                  { key: 'useful', label: t('feedbackUseful') },
                  { key: 'not_useful', label: t('feedbackNotUseful') },
                ].map((choice) => (
                  <button
                    key={choice.key}
                    type="button"
                    style={{
                      ...FEEDBACK_BUTTON,
                      borderColor: feedbackChoice === choice.key ? 'var(--primary)' : 'var(--border-glow)',
                      color: feedbackChoice === choice.key ? 'var(--primary)' : 'var(--text)',
                    }}
                    disabled={!feedbackEnabled || feedbackState==='saving'}
                    onClick={() => submitFeedback(choice.key)}
                    aria-label={`提交今日反馈：${choice.label}`}
                    title={`提交反馈：${choice.label}`}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
              <p role="status">{t(feedbackState==='cleared'?'feedback_cleared':!feedbackEnabled ? 'feedbackUnavailable' : `feedback_${feedbackState}`)}</p>
              {feedbackEnabled && <button type="button" aria-label={t(confirmFeedbackClear?'feedbackClearConfirm':'feedbackClear')} disabled={feedbackState==='saving'||Boolean(busyAction)} onClick={()=>confirmFeedbackClear ? clearFeedback() : setConfirmFeedbackClear(true)}>{t(confirmFeedbackClear?'feedbackClearConfirm':'feedbackClear')}</button>}
              {confirmFeedbackClear && <button type="button" aria-label={t('feedbackClearCancel')} onClick={()=>setConfirmFeedbackClear(false)}>{t('feedbackClearCancel')}</button>}
              {feedbackAt ? (
                <p style={{ ...META, margin: '0 0 10px' }}>
                  上次反馈：{new Date(feedbackAt).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                </p>
              ) : null}
              <div style={FEEDBACK_FOOTER}>
                <a href="/review" style={LINK} aria-label="打开本周复盘">
                  {t('weeklyReviewLink', { defaultMessage: '本周复盘' })} →
                </a>
                <a href="/strategic-radar" style={LINK} aria-label="打开战略雷达">
                  {t('radarLink', { defaultMessage: '战略雷达' })} →
                </a>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
