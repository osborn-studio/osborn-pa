'use client';
// components/health/NutritionView.jsx — Task 10 (plan §Task 10; design
// doc §5.3 · Nutrition). Tracks the Delicouch quality inputs the daily
// decision engine uses: 蔬菜、盐、水、蛋白质、乳制品/替代品、抗性淀粉、
// 进餐时机. Values persist to life-horizon-store#signals under a nested
// nutrition field so they share the same sensitive-signals lifecycle.

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadSlot, saveSlot } from '../../lib/life-horizon-store';
import { useLocalScope } from '../useLocalScope';

const DEFAULT_NUTRITION = {
  vegetableServings: 5,
  saltIntake: 'moderate',
  waterCups: 8,
  proteinServings: 3,
  dairyPreference: 'plant',
  resistantStarch: 'sometimes',
  mealTiming: 'regular',
  notes: '',
};

const SALT = [
  { value: 'low', label: '偏少' },
  { value: 'moderate', label: '适中' },
  { value: 'high', label: '偏多' },
];

const DAIRY = [
  { value: 'dairy', label: '常规乳制品' },
  { value: 'plant', label: '植物替代品' },
  { value: 'mixed', label: '混合来源' },
  { value: 'none', label: '不摄入' },
];

const RESISTANT_STARCH = [
  { value: 'daily', label: '每日' },
  { value: 'sometimes', label: '偶尔' },
  { value: 'rarely', label: '很少' },
];

const MEAL_TIMING = [
  { value: 'regular', label: '按时三餐' },
  { value: 'time_restricted', label: '限时进食窗口' },
  { value: 'irregular', label: '不规律' },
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
  minHeight: 80,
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

export default function NutritionView() {
  const [values, setValues] = useState(DEFAULT_NUTRITION);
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
    const stored = loadSlot('signals');
    const slice = stored && typeof stored === 'object' && stored.nutrition && typeof stored.nutrition === 'object' ? stored.nutrition : null;
    const next = slice ? { ...DEFAULT_NUTRITION, ...slice } : DEFAULT_NUTRITION;
    setValues(next);
    setSavedAt(slice && slice.updatedAt ? slice.updatedAt : null);
    setHydrated(true);
    hydratedFor.current = scopeUser;
    hydratedSnapshot.current = JSON.stringify(next);
  }, [scopeReady, scopeUser, scopeVerified]); // verified: legacy device-only slots were adopted

  const set = useCallback((key, value) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const setNumber = useCallback(
    (key) => (event) => {
      const parsed = Number(event.target.value);
      set(key, Number.isFinite(parsed) ? parsed : 0);
    },
    [set],
  );

  const persist = useCallback(
    (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      const nextAt = new Date().toISOString();
      const existing = loadSlot('signals') || {};
      const merged = {
        ...existing,
        nutrition: { ...values, updatedAt: nextAt },
        updatedAt: nextAt,
      };
      // Slots are per signed-in user: without a known account nothing is stored, and that is reported.
      const saved = saveSlot('signals', merged);
      setSaveFailed(!saved);
      if (!saved) return;
      setSavedAt(nextAt);
    },
    [values],
  );

  return (
    <form onSubmit={persist} aria-label="Nutrition 营养输入">
      <section style={CARD} aria-label="蔬菜与水">
        <h2 style={CARD_TITLE}>蔬菜与水</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="vegetable-servings">
            蔬菜份数
            <input
              id="vegetable-servings"
              type="number"
              min="0"
              max="20"
              style={INPUT}
              value={values.vegetableServings}
              onChange={setNumber('vegetableServings')}
              aria-label="记录今日蔬菜份数"
            />
          </label>
          <label style={LABEL} htmlFor="water-cups">
            水（杯）
            <input
              id="water-cups"
              type="number"
              min="0"
              max="30"
              style={INPUT}
              value={values.waterCups}
              onChange={setNumber('waterCups')}
              aria-label="记录今日饮水杯数"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="盐与蛋白质">
        <h2 style={CARD_TITLE}>盐与蛋白质</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="salt-intake">
            盐摄入
            <select
              id="salt-intake"
              style={SELECT}
              value={values.saltIntake}
              onChange={(e) => set('saltIntake', e.target.value)}
              aria-label="选择今日盐摄入水平"
            >
              {SALT.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label style={LABEL} htmlFor="protein-servings">
            蛋白质份数
            <input
              id="protein-servings"
              type="number"
              min="0"
              max="12"
              style={INPUT}
              value={values.proteinServings}
              onChange={setNumber('proteinServings')}
              aria-label="记录今日蛋白质份数"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="乳制品与替代品">
        <h2 style={CARD_TITLE}>乳制品与替代品</h2>
        <label style={LABEL} htmlFor="dairy-preference">
          乳制品来源偏好
          <select
            id="dairy-preference"
            style={SELECT}
            value={values.dairyPreference}
            onChange={(e) => set('dairyPreference', e.target.value)}
            aria-label="选择乳制品或替代品来源"
          >
            {DAIRY.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="抗性淀粉">
        <h2 style={CARD_TITLE}>抗性淀粉</h2>
        <label style={LABEL} htmlFor="resistant-starch">
          抗性淀粉食物频率
          <select
            id="resistant-starch"
            style={SELECT}
            value={values.resistantStarch}
            onChange={(e) => set('resistantStarch', e.target.value)}
            aria-label="选择抗性淀粉食物频率"
          >
            {RESISTANT_STARCH.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="进餐时机">
        <h2 style={CARD_TITLE}>进餐时机</h2>
        <label style={LABEL} htmlFor="meal-timing">
          进餐时机
          <select
            id="meal-timing"
            style={SELECT}
            value={values.mealTiming}
            onChange={(e) => set('mealTiming', e.target.value)}
            aria-label="选择今日进餐时机"
          >
            {MEAL_TIMING.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="备注">
        <h2 style={CARD_TITLE}>备注</h2>
        <label style={LABEL} htmlFor="nutrition-notes">
          今日饮食备注
          <textarea
            id="nutrition-notes"
            style={TEXTAREA}
            value={values.notes}
            onChange={(e) => set('notes', e.target.value)}
            placeholder="外食、社交场景或需要调整的饮食安排。"
            aria-label="记录今日饮食备注"
          />
        </label>
      </section>

      <div style={SAVE_ROW}>
        <button type="submit" style={SAVE_BUTTON} aria-label="将今日营养输入保存到本地设备" disabled={!hydrated || !scopeUser}>
          保存到本地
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
