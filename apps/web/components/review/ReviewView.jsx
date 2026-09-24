'use client';
// components/review/ReviewView.jsx — Phase 2 Review 周报视图
// （blueprint v2 §7 Review 行）。回答「我这一周到底把时间花哪了」：
// 7 日精力趋势 + 本周日复盘 + 周复盘 + 完成度摘要。数据走 /api/life/*，
// 文案经 next-intl（review 命名空间）。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { isEnergyValue } from '../../lib/data-domains.js';
import { getTZ } from '../lib';
import { addDaysToISODate } from '../../lib/i18n/timezone.js';
import { weekStartISO, weekDaysISO, buildEnergyMatrix, summarizeWeek } from './logic.js';

// Task 9 retires components/today/EnergyBudget; the three-kind vocabulary
// lives with the /review surface now that /today no longer captures energy.
export const ENERGY_KINDS = ['energy', 'mood', 'focus'];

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

export default function ReviewView() {
  const t = useTranslations('review');
  const tz = getTZ();
  const [weekOffset, setWeekOffset] = useState(0);
  const weekStart = useMemo(() => weekStartISO(tz, weekOffset), [tz, weekOffset]);
  const weekEnd = useMemo(() => addDaysToISODate(weekStart, 6), [weekStart]);
  const days = useMemo(() => weekDaysISO(weekStart), [weekStart]);

  const [sourceStatus, setSourceStatus] = useState({});
  const [updatedAt, setUpdatedAt] = useState(null);
  const [energy, setEnergy] = useState(null);
  const [dayReviews, setDayReviews] = useState(null);
  const [weekReview, setWeekReview] = useState(null);
  const [goals, setGoals] = useState([]);
  const [events, setEvents] = useState([]);
  const [note, setNote] = useState('');
  const [saveState, setSaveState] = useState('idle'); // idle | saving | saved

  useEffect(() => {
    let cancelled = false;
    setSourceStatus({});
    setEnergy(null); setDayReviews(null); setGoals([]); setEvents([]);
    setWeekReview(null); setNote(''); setUpdatedAt(null);
    (async () => {
      const grab = async (request) => {
        try {
          const res = await request;
          return res.ok ? await res.json() : null;
        } catch { return null; }
      };
      const [en, dr, wr, g, ev] = await Promise.all([
        grab(fetch(`/api/life/energy?from=${weekStart}&to=${weekEnd}`)),
        grab(fetch(`/api/life/reviews?period=day&from=${weekStart}&to=${weekEnd}`)),
        grab(fetch(`/api/life/reviews?period=week&from=${weekStart}&to=${weekStart}`)),
        grab(fetch('/api/life/goals')),
        grab(fetch(`/api/life/calendar?from=${weekStart}&to=${weekEnd}`)),
      ]);
      if (cancelled) return;
      setSourceStatus(Object.fromEntries(['energy', 'daily', 'weekly', 'goals', 'events'].map((key, i) => [key, Array.isArray([en, dr, wr, g, ev][i]) ? 'ready' : 'unavailable'])));
      setUpdatedAt(new Date().toISOString());
      setEnergy(Array.isArray(en) ? en : []);
      setDayReviews(Array.isArray(dr) ? dr : []);
      const w = Array.isArray(wr) && wr[0] ? wr[0] : null;
      setWeekReview(w);
      setNote(w?.content?.note || '');
      setGoals(Array.isArray(g) ? g : []);
      setEvents(Array.isArray(ev) ? ev : []);
    })();
    return () => { cancelled = true; };
  }, [weekStart, weekEnd]);

  const invalidSamples = (energy || []).filter(e => !isEnergyValue(e?.value)).length;
  const matrix = useMemo(() => buildEnergyMatrix(energy), [energy]);
  const summary = useMemo(() => summarizeWeek({ goals, events, weekStart }), [goals, events, weekStart]);
  const dayReviewByDate = useMemo(() => {
    const m = {};
    for (const r of dayReviews || []) m[r.periodStart] = r;
    return m;
  }, [dayReviews]);

  const saveWeekReview = useCallback(async () => {
    if (!note.trim() || saveState === 'saving') return;
    setSaveState('saving');
    try {
      const res = await fetch('/api/life/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          period: 'week',
          periodStart: weekStart,
          content: { ...(weekReview?.content || {}), note: note.trim() },
        }),
      });
      if (res.ok) {
        setWeekReview(await res.json());
        setSaveState('saved');
        setTimeout(() => setSaveState('idle'), 2000);
      } else setSaveState('idle');
    } catch { setSaveState('idle'); }
  }, [note, saveState, weekReview, weekStart]);

  const DAY_LABELS = [t('mon'), t('tue'), t('wed'), t('thu'), t('fri'), t('sat'), t('sun')];

  return (
    <div style={{ maxWidth: 640, margin: '0 auto', padding: '20px 14px calc(90px + env(safe-area-inset-bottom, 0px))' }}>
      {/* ── 标题 + 周切换 ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-display)' }}>
            {t('title')}
          </h1>
          <p style={{ ...MUTED, marginTop: 4 }}>{weekStart} ~ {weekEnd}</p>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" aria-label={t('prevWeek')} onClick={() => setWeekOffset((o) => o - 1)} style={NAV_BTN}>←</button>
          <button
            type="button"
            aria-label={t('nextWeek')}
            onClick={() => setWeekOffset((o) => Math.min(0, o + 1))}
            disabled={weekOffset >= 0}
            style={{ ...NAV_BTN, opacity: weekOffset >= 0 ? 0.4 : 1 }}
          >→</button>
        </div>
      </div>

      {/* ── 完成度摘要 ── */}
      <section style={CARD} aria-label={t('summaryTitle')}>
        <h2 style={CARD_TITLE}>{t('summaryTitle')}</h2>
        <div style={{ display: 'flex', gap: 28 }}>
          <div>
            <div style={{ fontSize: 26, fontWeight: 700, color: 'var(--primary)', fontFamily: 'var(--font-display)' }}>{sourceStatus.goals === 'ready' ? summary.goalsDone : '—'}</div>
            <div style={MUTED}>{t('goalsDone')}</div>
            {sourceStatus.goals==='unavailable' && <p role="status">{t('unavailable')}</p>}
          </div>
          <div>
            <div style={{ fontSize: 26, fontWeight: 700, color: 'var(--accent)', fontFamily: 'var(--font-display)' }}>{sourceStatus.events === 'ready' ? summary.eventsCount : '—'}</div>
            <div style={MUTED}>{t('eventsCount')}</div>
            {sourceStatus.events==='unavailable' && <p role="status">{t('unavailable')}</p>}
          </div>
        </div>
      </section>

      {/* ── 7 日精力趋势 ── */}
      <section style={CARD} aria-label={t('energyTrendTitle')}>
        <h2 style={CARD_TITLE}>{t('energyTrendTitle')}</h2>
        {invalidSamples > 0 && <p role="status" style={MUTED}>{t('invalidSamples', { count: invalidSamples })}</p>}
        {sourceStatus.energy === 'unavailable' ? <p role="status" style={MUTED}>{t('unavailable')}</p> : energy === null ? (
          <p style={MUTED}>{t('loading')}</p>
        ) : (
          ENERGY_KINDS.map((kind) => (
            <div key={kind} style={{ display: 'flex', alignItems: 'flex-end', gap: 8, padding: '8px 0' }}>
              <span style={{ fontSize: 12, color: 'var(--text-dim)', width: 40, flexShrink: 0 }}>{t(`kind_${kind}`)}</span>
              <div style={{ display: 'flex', gap: 6, flex: 1, alignItems: 'flex-end', height: 44 }}>
                {days.map((d, i) => {
                  const v = matrix[kind]?.[d];
                  return (
                    <div key={d} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }} role="img" aria-label={`${d}: ${v ?? t('missing')}`} title={`${d}: ${v ?? '–'}`}>
                      <div style={{
                        width: '100%', maxWidth: 22,
                        height: v != null ? `${Math.max(2, v * 4)}px` : '2px',
                        borderRadius: 3,
                        background: v != null ? 'var(--primary)' : 'rgba(255,255,255,0.08)',
                        opacity: v != null ? 0.35 + 0.065 * v : 1,
                      }} />
                      <span style={{ fontSize: 9, color: 'var(--text-dim)' }}>{DAY_LABELS[i]}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </section>

      {/* ── 本周日复盘 ── */}
      <section style={CARD} aria-label={t('dailyTitle')}>
        <h2 style={CARD_TITLE}>{t('dailyTitle')}</h2>
        {sourceStatus.daily === 'unavailable' ? <p role="status" style={MUTED}>{t('unavailable')}</p> : dayReviews === null ? (
          <p style={MUTED}>{t('loading')}</p>
        ) : (
          days.map((d, i) => {
            const r = dayReviewByDate[d];
            return (
              <div key={d} style={{ display: 'flex', gap: 12, padding: '7px 0', borderBottom: i < 6 ? '1px solid var(--border)' : 'none' }}>
                <span style={{ fontSize: 12, fontFamily: 'var(--font-mono, monospace)', color: 'var(--text-dim)', width: 76, flexShrink: 0 }}>
                  {d.slice(5)} {DAY_LABELS[i]}
                </span>
                <span style={{ fontSize: 13, color: r ? 'var(--text)' : 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {r?.content?.note || t('noEntry')}
                </span>
              </div>
            );
          })
        )}
      </section>

      {/* ── 周复盘 ── */}
      <section style={CARD} aria-label={t('weeklyTitle')}>
        <h2 style={CARD_TITLE}>{t('weeklyTitle')}</h2>
        {sourceStatus.weekly === 'unavailable' && <p role="status">{t('unavailable')}</p>}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('weeklyPlaceholder')}
          rows={4}
          style={{
            width: '100%', boxSizing: 'border-box', resize: 'vertical',
            background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 13,
            padding: '10px 12px', fontFamily: 'var(--font-body)', outline: 'none',
          }}
        />
        <button
          type="button"
          onClick={saveWeekReview}
          disabled={sourceStatus.weekly !== 'ready' || !note.trim() || saveState === 'saving'}
          style={{
            marginTop: 8, padding: '8px 18px', fontSize: 13, fontWeight: 600,
            borderRadius: 'var(--radius-md)', border: '1px solid var(--border-glow)',
            background: 'var(--glass)', color: 'var(--primary)',
            cursor: note.trim() ? 'pointer' : 'default',
            opacity: note.trim() ? 1 : 0.5, fontFamily: 'var(--font-body)',
          }}
        >
          {saveState === 'saved' ? t('saved') : t('save')}
        </button>
      </section>

      {updatedAt && <p style={MUTED}>{t('lastAttempt')}: <time dateTime={updatedAt}>{new Date(updatedAt).toLocaleString()}</time></p>}
      <a href="/today" style={{ display: 'inline-block', fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
        ← {t('backToToday')}
      </a>
    </div>
  );
}

const NAV_BTN = {
  background: 'rgba(255,255,255,.04)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  color: 'var(--text)',
  fontSize: 14,
  padding: '4px 12px',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};
