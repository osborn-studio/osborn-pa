'use client';
// components/today/EnergyBudget.jsx — Today 首屏的精力预算卡片
// （blueprint v2 §7 Energy 模块的第一个 UI 消费者）。
// 三个维度（energy/mood/focus）各一行 0–10 打点；点按即 upsert 到
// /api/life/energy（slot='day'），乐观更新。

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

const TOKEN = process.env.NEXT_PUBLIC_INBOX_TOKEN;
const HDRS = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};

export const ENERGY_KINDS = ['energy', 'mood', 'focus'];
const DOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export default function EnergyBudget({ date, card, cardTitle }) {
  const t = useTranslations('today');
  const [values, setValues] = useState({}); // kind → value

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/life/energy?date=${date}`, { headers: HDRS });
        if (!res.ok || cancelled) return;
        const rows = await res.json();
        const next = {};
        for (const r of rows) if (r.slot === 'day') next[r.kind] = r.value;
        setValues(next);
      } catch { /* offline → stay empty */ }
    })();
    return () => { cancelled = true; };
  }, [date]);

  const tap = async (kind, value) => {
    setValues((v) => ({ ...v, [kind]: value })); // optimistic
    try {
      await fetch('/api/life/energy', {
        method: 'POST',
        headers: { ...HDRS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, slot: 'day', kind, value }),
      });
    } catch { /* optimistic value stays; next load reconciles */ }
  };

  return (
    <section style={card} aria-label={t('energyTitle')}>
      <h2 style={cardTitle}>{t('energyTitle')}</h2>
      {ENERGY_KINDS.map((kind) => (
        <div key={kind} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
          <span style={{ fontSize: 12, color: 'var(--text-dim)', width: 40, flexShrink: 0 }}>
            {t(`energyKind_${kind}`)}
          </span>
          <div style={{ display: 'flex', gap: 5, flex: 1 }} role="radiogroup" aria-label={t(`energyKind_${kind}`)}>
            {DOTS.map((v) => {
              const active = (values[kind] ?? 0) >= v;
              return (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={values[kind] === v}
                  aria-label={String(v)}
                  onClick={() => tap(kind, v)}
                  style={{
                    width: 16, height: 16, borderRadius: '50%', padding: 0,
                    cursor: 'pointer', border: '1px solid var(--border-glow)',
                    background: active ? 'var(--primary)' : 'rgba(255,255,255,0.04)',
                    opacity: active ? 0.35 + 0.065 * v : 1,
                  }}
                />
              );
            })}
          </div>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary)', width: 20, textAlign: 'right' }}>
            {values[kind] ?? '–'}
          </span>
        </div>
      ))}
    </section>
  );
}
