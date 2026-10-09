'use client';
// components/health/SignalsView.jsx — Task 10 (plan §Task 10; design doc
// §5.3 · Signals). Renders the daily body/context signals the daily
// decision engine reads: 睡眠、静息心率、HRV、活动、训练、天气、经授权
// 的代谢摘要. Everything is stored in life-horizon-store#signals; only
// the daily decision engine (via the adapter) may project a subset into
// PA Cloud through toCloudSummary.

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadSlot, saveSlot } from '../../lib/life-horizon-store';
import { useLocalScope } from '../useLocalScope';

const DEFAULTS = {
  sleepMinutes: 420,
  sleepQuality: 'good',
  restingHeartRate: 58,
  hrvMs: 62,
  activeMinutes: 45,
  standHours: 8,
  trainingLoad: 'moderate',
  weatherConditions: 'clear',
  metabolicSummary: 'stable',
  notes: '',
};

const SLEEP_QUALITY = [
  { value: 'poor', label: '较差' },
  { value: 'fair', label: '一般' },
  { value: 'good', label: '良好' },
  { value: 'excellent', label: '非常好' },
];

const TRAINING_LOAD = [
  { value: 'recovery', label: '恢复日' },
  { value: 'light', label: '轻量' },
  { value: 'moderate', label: '中等' },
  { value: 'hard', label: '较高' },
];

const WEATHER = [
  { value: 'clear', label: '晴朗' },
  { value: 'cloudy', label: '多云' },
  { value: 'rain', label: '雨' },
  { value: 'snow', label: '雪' },
  { value: 'storm', label: '风暴' },
  { value: 'fog', label: '雾' },
];

const METABOLIC = [
  { value: 'stable', label: '稳定' },
  { value: 'drift', label: '出现漂移' },
  { value: 'unknown', label: '尚未授权' },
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

const CALLOUT = {
  margin: '10px 0 0',
  padding: '10px 12px',
  fontSize: 12.5,
  color: 'var(--text)',
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  lineHeight: 1.5,
};

export default function SignalsView() {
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
    const stored = loadSlot('signals');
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
      // Slots are per signed-in user: without a known account nothing is stored, and that is reported.
      const saved = saveSlot('signals', { ...values, updatedAt: nextAt });
      setSaveFailed(!saved);
      if (!saved) return;
      setSavedAt(nextAt);
    },
    [values],
  );

  return (
    <form onSubmit={persist} aria-label="Signals 每日信号">
      <section style={CARD} aria-label="睡眠信号">
        <h2 style={CARD_TITLE}>睡眠</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="sleep-minutes">
            睡眠时长（分钟）
            <input
              id="sleep-minutes"
              type="number"
              min="0"
              max="900"
              step="5"
              style={INPUT}
              value={values.sleepMinutes}
              onChange={setNumber('sleepMinutes')}
              aria-label="记录昨晚睡眠时长（分钟）"
            />
          </label>
          <label style={LABEL} htmlFor="sleep-quality">
            主观睡眠质量
            <select
              id="sleep-quality"
              style={SELECT}
              value={values.sleepQuality}
              onChange={(e) => set('sleepQuality', e.target.value)}
              aria-label="选择昨晚睡眠质量"
            >
              {SLEEP_QUALITY.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="静息心率与 HRV">
        <h2 style={CARD_TITLE}>静息心率 / HRV</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="resting-hr">
            静息心率（bpm）
            <input
              id="resting-hr"
              type="number"
              min="30"
              max="120"
              style={INPUT}
              value={values.restingHeartRate}
              onChange={setNumber('restingHeartRate')}
              aria-label="记录早晨静息心率"
            />
          </label>
          <label style={LABEL} htmlFor="hrv-ms">
            HRV（ms）
            <input
              id="hrv-ms"
              type="number"
              min="10"
              max="200"
              style={INPUT}
              value={values.hrvMs}
              onChange={setNumber('hrvMs')}
              aria-label="记录 HRV 数值"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="活动">
        <h2 style={CARD_TITLE}>活动</h2>
        <div style={FIELD_ROW}>
          <label style={LABEL} htmlFor="active-minutes">
            活动分钟数
            <input
              id="active-minutes"
              type="number"
              min="0"
              max="600"
              style={INPUT}
              value={values.activeMinutes}
              onChange={setNumber('activeMinutes')}
              aria-label="记录今日活动分钟数"
            />
          </label>
          <label style={LABEL} htmlFor="stand-hours">
            站立小时数
            <input
              id="stand-hours"
              type="number"
              min="0"
              max="24"
              style={INPUT}
              value={values.standHours}
              onChange={setNumber('standHours')}
              aria-label="记录今日站立小时数"
            />
          </label>
        </div>
      </section>

      <section style={CARD} aria-label="训练负荷">
        <h2 style={CARD_TITLE}>训练</h2>
        <label style={LABEL} htmlFor="training-load">
          今日训练负荷
          <select
            id="training-load"
            style={SELECT}
            value={values.trainingLoad}
            onChange={(e) => set('trainingLoad', e.target.value)}
            aria-label="选择今日训练负荷"
          >
            {TRAINING_LOAD.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="天气">
        <h2 style={CARD_TITLE}>天气</h2>
        <label style={LABEL} htmlFor="weather-conditions">
          天气状况
          <select
            id="weather-conditions"
            style={SELECT}
            value={values.weatherConditions}
            onChange={(e) => set('weatherConditions', e.target.value)}
            aria-label="选择今日天气状况"
          >
            {WEATHER.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section style={CARD} aria-label="经授权的代谢摘要">
        <h2 style={CARD_TITLE}>代谢摘要（授权后）</h2>
        <label style={LABEL} htmlFor="metabolic-summary">
          代谢趋势
          <select
            id="metabolic-summary"
            style={SELECT}
            value={values.metabolicSummary}
            onChange={(e) => set('metabolicSummary', e.target.value)}
            aria-label="选择授权后的代谢趋势"
          >
            {METABOLIC.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <p style={CALLOUT}>
          持续观察到静息心率、HRV 或代谢趋势的异常变化，建议记录后寻求专业评估，不要自行下结论。
        </p>
      </section>

      <section style={CARD} aria-label="备注">
        <h2 style={CARD_TITLE}>备注</h2>
        <label style={LABEL} htmlFor="signals-notes">
          今日信号备注
          <textarea
            id="signals-notes"
            style={TEXTAREA}
            value={values.notes}
            onChange={(e) => set('notes', e.target.value)}
            placeholder="出行、时差、月经周期或其他影响信号的因素。"
            aria-label="记录今日信号备注"
          />
        </label>
      </section>

      <div style={SAVE_ROW}>
        <button type="submit" style={SAVE_BUTTON} aria-label="将今日信号保存到本地设备" disabled={!hydrated || !scopeUser}>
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
