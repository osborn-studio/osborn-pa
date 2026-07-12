'use client';
// components/health/ReviewView.jsx — Task 10 (plan §Task 10; design doc
// §5.3 · Review). Delicouch-style recap: for each daily decision we
// show the suggestion vs. the user's actual behavior vs. the observed
// outcome. Non-diagnostic — Review reports what happened; it does not
// assign a medical judgment.

import { useEffect, useState } from 'react';

const CARD = {
  background: 'var(--bg-2)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  padding: '16px 18px',
  marginBottom: 14,
  color: 'var(--text)',
};

const CARD_TITLE = {
  margin: '0 0 10px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-body)',
};

const ROW_HEAD = {
  display: 'grid',
  gridTemplateColumns: '1.5fr 1fr 1fr 1fr',
  gap: 12,
  padding: '10px 12px',
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  marginBottom: 6,
};

const ROW = {
  display: 'grid',
  gridTemplateColumns: '1.5fr 1fr 1fr 1fr',
  gap: 12,
  padding: '10px 12px',
  fontSize: 13.5,
  color: 'var(--text)',
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  marginBottom: 6,
  lineHeight: 1.5,
};

const META = {
  margin: 0,
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

const FALLBACK = [
  {
    category: '工作专注',
    suggestion: '为最重要的一件事预留 90 分钟深度工作时段。',
    actual: '仅保护了 45 分钟。',
    outcome: '主观完成度中等，晚间需再补一轮回顾。',
  },
  {
    category: '训练恢复',
    suggestion: '把训练降为 Zone 2 40 分钟。',
    actual: '按建议执行。',
    outcome: 'HRV 保持稳定，主观疲劳下降。',
  },
  {
    category: '营养代谢',
    suggestion: '午餐蔬菜先行，蛋白质 2 份。',
    actual: '外食，蔬菜不足。',
    outcome: '下午能量下降，晚间需补水与蔬菜。',
  },
  {
    category: '睡眠晚间',
    suggestion: '22:30 关机并设置起床锚点。',
    actual: '延后至 23:20 关机。',
    outcome: '入睡稍晚，明日建议维持锚点不补觉。',
  },
];

export default function ReviewView() {
  const [entries, setEntries] = useState(FALLBACK);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const res = await fetch('/api/life-horizon/feedback?window=today', {
          method: 'GET',
          credentials: 'include',
        });
        if (!res.ok) {
          setStatus('fallback');
          return;
        }
        const payload = await res.json();
        if (cancelled) return;
        if (Array.isArray(payload?.entries) && payload.entries.length > 0) {
          setEntries(payload.entries);
        }
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err && err.message ? err.message : '未知错误');
        setStatus('fallback');
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div aria-label="Life Horizon 复盘">
      <section style={CARD} aria-label="今日建议 · 实际 · 结果">
        <h2 style={CARD_TITLE}>建议 vs 实际 vs 结果</h2>
        <div style={ROW_HEAD} role="row">
          <span role="columnheader">类别</span>
          <span role="columnheader">建议</span>
          <span role="columnheader">实际</span>
          <span role="columnheader">结果</span>
        </div>
        {entries.map((entry, idx) => (
          <div key={entry.category || idx} style={ROW} role="row">
            <span role="cell">
              <strong style={{ fontWeight: 600 }}>{entry.category}</strong>
            </span>
            <span role="cell">{entry.suggestion || '—'}</span>
            <span role="cell">{entry.actual || '—'}</span>
            <span role="cell">{entry.outcome || '—'}</span>
          </div>
        ))}
        {status === 'loading' ? <p style={META}>正在读取今日复盘…</p> : null}
        {status === 'fallback' ? (
          <p style={META}>
            {error ? `复盘数据暂不可用（${error}），显示示意结构。` : '尚无今日复盘记录，展示示意结构。'}
          </p>
        ) : null}
      </section>
    </div>
  );
}
