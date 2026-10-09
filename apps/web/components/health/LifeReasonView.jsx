'use client';
// components/health/LifeReasonView.jsx — Task 10 (plan §Task 10; design
// doc §5.3 · Life Reason). Anchors the personal baseline: 起床锚点、
// 睡眠窗口、训练基线、营养规则、工作与专注优先级. Everything writes to
// the versioned life-horizon-store profile slot; nothing leaves the
// device unless the adapter later projects it through toCloudSummary.

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadSlot, saveSlot } from '../../lib/life-horizon-store';
import { useLocalScope } from '../useLocalScope';

const DEFAULTS = {
  wakeAnchor: '06:30',
  sleepStart: '22:30',
  sleepEnd: '06:30',
  trainingBaseline: 'zone2',
  nutritionRule: 'vegetables_first',
  focusPriority: 'deep_work_morning',
  notes: '',
};

const TRAINING_OPTIONS = [
  { value: 'walking', label: '步行为主' },
  { value: 'zone2', label: 'Zone 2 有氧' },
  { value: 'strength', label: '力量与稳定' },
  { value: 'mixed', label: '混合训练' },
];

const NUTRITION_OPTIONS = [
  { value: 'vegetables_first', label: '蔬菜优先，主食适量' },
  { value: 'protein_first', label: '蛋白质优先，均衡碳水' },
  { value: 'time_restricted', label: '限时进食窗口' },
  { value: 'balanced', label: '常规均衡' },
];

const FOCUS_OPTIONS = [
  { value: 'deep_work_morning', label: '上午深度工作优先' },
  { value: 'meetings_afternoon', label: '下午集中会议' },
  { value: 'protect_flow', label: '全天保护深度状态' },
  { value: 'flexible', label: '弹性安排' },
];

const CARD = {
  background: 'var(--bg-2)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  padding: '16px 18px',
  marginBottom: 14,
  color: 'var(--text)',
};

const CARD_TITLE = {
  margin: '0 0 8px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-body)',
};

const FIELD_ROW = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
  gap: 12,
  alignItems: 'end',
};

const LABEL = {
  display: 'block',
  marginBottom: 6,
  fontSize: 12.5,
  color: 'var(--text-muted, #7a8899)',
  fontFamily: 'var(--font-body)',
};

const INPUT = {
  width: '100%',
  padding: '9px 12px',
  fontSize: 13.5,
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-1)',
  color: 'var(--text)',
  fontFamily: 'var(--font-body)',
};

const SELECT = { ...INPUT, appearance: 'none' };

const TEXTAREA = {
  ...INPUT,
  minHeight: 96,
  resize: 'vertical',
  lineHeight: 1.5,
};

const SAVE_ROW = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  marginTop: 8,
  flexWrap: 'wrap',
};

const SAVE_BUTTON = {
  padding: '8px 16px',
  fontSize: 13,
  fontWeight: 600,
  border: '1px solid var(--primary)',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--primary)',
  color: 'var(--bg-0)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const HINT = {
  margin: 0,
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

export default function LifeReasonView() {
  const [values, setValues] = useState(DEFAULTS);
  const [savedAt, setSavedAt] = useState(null);
  const [hydrated, setHydrated] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const { ready: scopeReady, userId: scopeUser, verified: scopeVerified } = useLocalScope();
  // Per-user slots (design §3.7): hydrate for the current account; start over when the account
  // changes (another tab may have switched). When the SAME account merely becomes verified
  // (reconnect adopts the legacy slot), re-hydrate only a pristine form: unsaved edits are kept.
  const latestValues = useRef(values);
  latestValues.current = values;
  const hydratedFor = useRef(undefined);
  const hydratedSnapshot = useRef(null);
  useEffect(() => {
    if (!scopeReady) { setHydrated(false); return; }
    const userChanged = hydratedFor.current !== scopeUser;
    const pristine = hydratedSnapshot.current === null || JSON.stringify(latestValues.current) === hydratedSnapshot.current;
    if (!userChanged && !pristine) return;
    const stored = loadSlot('profile');
    const next = stored && typeof stored === 'object' ? { ...DEFAULTS, ...stored } : DEFAULTS;
    setValues(next);
    setSavedAt(stored && typeof stored.updatedAt === 'string' ? stored.updatedAt : null);
    setHydrated(true);
    hydratedFor.current = scopeUser;
    hydratedSnapshot.current = JSON.stringify(next);
  }, [scopeReady, scopeUser, scopeVerified]); // verified: legacy device-only slots were adopted

  const set = useCallback((key, value) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const persist = useCallback(
    (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      const nextAt = new Date().toISOString();
      const payload = { ...values, updatedAt: nextAt };
      // Slots are per signed-in user: without a known account nothing is stored, and that is reported.
      const saved = saveSlot('profile', payload);
      setSaveFailed(!saved);
      if (!saved) return;
      setSavedAt(nextAt);
    },
    [values],
  );

  return (
    <form onSubmit={persist} aria-label="Life Reason 基线设置">
      <section style={CARD} aria-label="起床锚点与睡眠窗口">
        <h2 style={CARD_TITLE}>起床锚点</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="wake-anchor">
            起床时间
            <input
              id="wake-anchor"
              type="time"
              style={INPUT}
              value={values.wakeAnchor}
              onChange={(e) => set('wakeAnchor', e.target.value)}
              aria-label="设置起床锚点时间"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="睡眠窗口">
        <h2 style={CARD_TITLE}>睡眠窗口</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="sleep-start">
            期望入睡
            <input
              id="sleep-start"
              type="time"
              style={INPUT}
              value={values.sleepStart}
              onChange={(e) => set('sleepStart', e.target.value)}
              aria-label="设置期望入睡时间"
            />
          </label>
          <label style={LABEL} htmlFor="sleep-end">
            期望醒来
            <input
              id="sleep-end"
              type="time"
              style={INPUT}
              value={values.sleepEnd}
              onChange={(e) => set('sleepEnd', e.target.value)}
              aria-label="设置期望醒来时间"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="训练基线">
        <h2 style={CARD_TITLE}>训练基线</h2>
        <label style={LABEL} htmlFor="training-baseline">
          日常训练主线
          <select
            id="training-baseline"
            style={SELECT}
            value={values.trainingBaseline}
            onChange={(e) => set('trainingBaseline', e.target.value)}
            aria-label="选择训练基线"
          >
            {TRAINING_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="营养规则">
        <h2 style={CARD_TITLE}>营养规则</h2>
        <label style={LABEL} htmlFor="nutrition-rule">
          日常饮食规则
          <select
            id="nutrition-rule"
            style={SELECT}
            value={values.nutritionRule}
            onChange={(e) => set('nutritionRule', e.target.value)}
            aria-label="选择营养规则"
          >
            {NUTRITION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="工作与专注优先级">
        <h2 style={CARD_TITLE}>工作与专注优先级</h2>
        <label style={LABEL} htmlFor="focus-priority">
          今日专注策略
          <select
            id="focus-priority"
            style={SELECT}
            value={values.focusPriority}
            onChange={(e) => set('focusPriority', e.target.value)}
            aria-label="选择工作与专注优先级"
          >
            {FOCUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label style={{ ...LABEL, marginTop: 12 }} htmlFor="focus-notes">
          备注
          <textarea
            id="focus-notes"
            style={TEXTAREA}
            value={values.notes}
            onChange={(e) => set('notes', e.target.value)}
            placeholder="记录本周的工作节奏、家庭安排或需要保护的时间窗口。"
            aria-label="记录 Life Reason 备注"
          />
        </label>
      </section>

      <div style={SAVE_ROW}>
        <button type="submit" style={SAVE_BUTTON} aria-label="保存 Life Reason 基线到本地设备" disabled={!hydrated || !scopeUser}>
          保存基线到本地
        </button>
        {saveFailed && <p role="alert" style={HINT}>未保存：尚未确认登录账号，请稍后重试。</p>}
        <p style={HINT}>
          {hydrated
            ? savedAt
              ? `上次保存：${new Date(savedAt).toLocaleString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  month: '2-digit',
                  day: '2-digit',
                })}`
              : '尚未保存到本地存储。'
            : '正在读取本地存储…'}
        </p>
      </div>
    </form>
  );
}
