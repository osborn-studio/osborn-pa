'use client';
// components/today/TodayView.jsx — Phase 2 Today 首屏（blueprint v2 §7）。
// 单屏回答「今天我该关注什么」：推荐三件事 + 今日时间线 + 精力预算 +
// Resume 卡片 + 快速复盘。全部数据走 canonical /api/life/* 路由；
// 文案经 next-intl（today 命名空间）。
//
// 设计约束（blueprint §7 设计原则）：
//   - 深色 JARVIS 视觉直接继承现有 CSS token（var(--*)）。
//   - 移动优先：单列纵向流，配合 BottomNav 使用。
//   - 首屏是工作台不是营销页：无 hero、无空话，全是可操作内容。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getTZ } from '../lib';
import { localDateISO, localHHMM } from '../../lib/i18n/timezone.js';
import EnergyBudget from './EnergyBudget';
import { pickFocusThree, pickResumeGoal } from './logic.js';

const TOKEN = process.env.NEXT_PUBLIC_INBOX_TOKEN;
const HDRS = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};

const CARD = {
  background: 'var(--glass)',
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
const MUTED = { fontSize: 13, color: 'var(--text-dim)', margin: 0 };

function greetingKey(hour) {
  if (hour >= 5 && hour < 12) return 'greetingMorning';
  if (hour >= 12 && hour < 18) return 'greetingAfternoon';
  return 'greetingEvening';
}

export default function TodayView() {
  const t = useTranslations('today');
  const today = localDateISO(getTZ());
  const [goals, setGoals] = useState(null);
  const [events, setEvents] = useState(null);
  const [recentCapture, setRecentCapture] = useState(null);
  const [review, setReview] = useState(null);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewState, setReviewState] = useState('idle'); // idle | saving | saved

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const grab = async (url) => {
        try {
          const res = await fetch(url, { headers: HDRS });
          return res.ok ? await res.json() : null;
        } catch { return null; }
      };
      const [g, ev, ks, rv] = await Promise.all([
        grab('/api/life/goals'),
        grab(`/api/life/calendar?date=${today}`),
        grab('/api/knowledge-stats'),
        grab(`/api/life/reviews?period=day&from=${today}&to=${today}`),
      ]);
      if (cancelled) return;
      setGoals(Array.isArray(g) ? g : []);
      setEvents(Array.isArray(ev) ? ev : []);
      setRecentCapture(ks?.recent?.[0] || null);
      const r = Array.isArray(rv) && rv[0] ? rv[0] : null;
      setReview(r);
      if (r?.content?.note) setReviewNote(r.content.note);
    })();
    return () => { cancelled = true; };
  }, [today]);

  const focus = useMemo(() => pickFocusThree(goals), [goals]);
  const resumeGoal = useMemo(() => pickResumeGoal(goals), [goals]);
  const timeline = useMemo(
    () => (events || []).slice().sort((a, b) => (a.timeStart || '99:99').localeCompare(b.timeStart || '99:99')),
    [events],
  );

  const saveReview = useCallback(async () => {
    if (!reviewNote.trim() || reviewState === 'saving') return;
    setReviewState('saving');
    try {
      const res = await fetch('/api/life/reviews', {
        method: 'POST',
        headers: { ...HDRS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          period: 'day',
          periodStart: today,
          content: { ...(review?.content || {}), note: reviewNote.trim() },
        }),
      });
      if (res.ok) {
        setReview(await res.json());
        setReviewState('saved');
        setTimeout(() => setReviewState('idle'), 2000);
      } else {
        setReviewState('idle');
      }
    } catch {
      setReviewState('idle');
    }
  }, [reviewNote, reviewState, review, today]);

  const hour = Number(localHHMM(getTZ()).split(':')[0]);

  return (
    <div style={{ maxWidth: 640, margin: '0 auto', padding: '20px 14px calc(90px + env(safe-area-inset-bottom, 0px))' }}>
      {/* ── 问候 + 日期 ── */}
      <div style={{ marginBottom: 18 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
          {t(greetingKey(hour))}
        </h1>
        <p style={{ ...MUTED, marginTop: 4 }}>{today}</p>
      </div>

      {/* ── 推荐三件事 ── */}
      <section style={CARD} aria-label={t('focusTitle')}>
        <h2 style={CARD_TITLE}>{t('focusTitle')}</h2>
        {goals === null ? (
          <p style={MUTED}>{t('loading')}</p>
        ) : focus.length === 0 ? (
          <p style={MUTED}>{t('focusEmpty')}</p>
        ) : (
          focus.map((g, i) => (
            <a
              key={g.id}
              href="/goal"
              style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0',
                borderBottom: i < focus.length - 1 ? '1px solid var(--border)' : 'none',
                textDecoration: 'none',
              }}
            >
              <span style={{
                width: 20, height: 20, borderRadius: 6, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 11, fontWeight: 700, color: 'var(--primary)',
                border: '1px solid var(--border-glow)',
              }}>{i + 1}</span>
              <span style={{ fontSize: 14, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {g.text}
              </span>
              {g.status === 'in_progress' && (
                <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--primary)', flexShrink: 0 }}>●</span>
              )}
            </a>
          ))
        )}
      </section>

      {/* ── 今日时间线 ── */}
      <section style={CARD} aria-label={t('timelineTitle')}>
        <h2 style={CARD_TITLE}>{t('timelineTitle')}</h2>
        {events === null ? (
          <p style={MUTED}>{t('loading')}</p>
        ) : timeline.length === 0 ? (
          <p style={MUTED}>{t('timelineEmpty')}</p>
        ) : (
          timeline.map((ev) => (
            <div key={ev.id} style={{ display: 'flex', alignItems: 'baseline', gap: 12, padding: '7px 0' }}>
              <span style={{ fontSize: 12, fontFamily: 'var(--font-mono, monospace)', color: 'var(--text-dim)', width: 44, flexShrink: 0 }}>
                {ev.timeStart || t('allDay')}
              </span>
              <span style={{
                fontSize: 14,
                color: ev.done ? 'var(--text-dim)' : 'var(--text)',
                textDecoration: ev.done ? 'line-through' : 'none',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {ev.title}
              </span>
            </div>
          ))
        )}
        <a href="/calendar" style={{ display: 'inline-block', marginTop: 8, fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
          {t('viewCalendar')} →
        </a>
      </section>

      {/* ── 精力预算 ── */}
      <EnergyBudget date={today} card={CARD} cardTitle={CARD_TITLE} />

      {/* ── Resume 卡片 ── */}
      <section style={CARD} aria-label={t('resumeTitle')}>
        <h2 style={CARD_TITLE}>{t('resumeTitle')}</h2>
        {resumeGoal ? (
          <a href="/goal" style={{ display: 'block', fontSize: 14, color: 'var(--text)', textDecoration: 'none', padding: '4px 0' }}>
            ▸ {t('resumeGoal')}<b style={{ color: 'var(--primary)' }}>{resumeGoal.text}</b>
          </a>
        ) : (
          <p style={MUTED}>{t('resumeEmpty')}</p>
        )}
        {recentCapture && (
          <a href="/knowledge" style={{ display: 'block', fontSize: 13, color: 'var(--text-dim)', textDecoration: 'none', padding: '4px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            ▸ {t('resumeCapture')}{recentCapture.title}
          </a>
        )}
      </section>

      {/* ── 快速复盘 ── */}
      <section style={CARD} aria-label={t('reviewTitle')}>
        <h2 style={CARD_TITLE}>{t('reviewTitle')}</h2>
        <textarea
          value={reviewNote}
          onChange={(e) => setReviewNote(e.target.value)}
          placeholder={t('reviewPlaceholder')}
          rows={3}
          style={{
            width: '100%', boxSizing: 'border-box', resize: 'vertical',
            background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 13,
            padding: '10px 12px', fontFamily: 'var(--font-body)', outline: 'none',
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
          <button
            type="button"
            onClick={saveReview}
            disabled={!reviewNote.trim() || reviewState === 'saving'}
            style={{
              padding: '8px 18px', fontSize: 13, fontWeight: 600,
              borderRadius: 'var(--radius-md)', border: '1px solid var(--border-glow)',
              background: 'var(--glass)', color: 'var(--primary)',
              cursor: reviewNote.trim() ? 'pointer' : 'default',
              opacity: reviewNote.trim() ? 1 : 0.5, fontFamily: 'var(--font-body)',
            }}
          >
            {reviewState === 'saved' ? t('reviewSaved') : t('reviewSave')}
          </button>
          <span style={{ display: 'flex', gap: 14 }}>
            <a href="/strategic-radar" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
              {t('radarLink')} →
            </a>
            <a href="/review" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
              {t('weeklyReviewLink')} →
            </a>
          </span>
        </div>
      </section>
    </div>
  );
}
