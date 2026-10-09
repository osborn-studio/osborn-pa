'use client';
// components/health/HealthOverview.jsx — Task 10 (plan §Task 10; design
// doc §5). Renders the Life Horizon overview: today's daily decision
// summary + a data-completeness marker + quick links into the deeper
// views. Any payload prepared for PA Cloud passes through the shared
// domain projection toCloudSummary so raw signals never leave the device.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toCloudSummary } from '@osborn-pa/life-horizon';
import { loadSlot } from '../../lib/life-horizon-store';
import { useLocalScope } from '../useLocalScope';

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

const LINK_ROW = {
  display: 'flex',
  gap: 10,
  flexWrap: 'wrap',
  marginTop: 8,
};

const QUICK_LINK = {
  padding: '7px 12px',
  fontSize: 12.5,
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--primary)',
  cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};

const META = {
  margin: 0,
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

function describeCompleteness(level) {
  if (level === 'limited') return '依据有限 · 数据完整度较低';
  if (level === 'partial') return '数据完整度中等';
  if (level === 'full') return '数据完整度充足';
  return '尚未评估数据完整度';
}

export default function HealthOverview({ onNavigate }) {
  const [decision, setDecision] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);
  const [authorization, setAuthorization] = useState(null);

  const { ready: scopeReady, userId: scopeUser, verified: scopeVerified } = useLocalScope();
  useEffect(() => {
    setAuthorization(null); // per-user slot; reset when the user changes
    if (!scopeReady) return;
    setAuthorization(loadSlot('authorization') || null);
    let cancelled = false;
    async function run() {
      try {
        const res = await fetch('/api/life-horizon/daily-decision', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ scope: 'overview' }),
        });
        if (!res.ok) {
          const detail = await res.json().catch(() => ({}));
          throw new Error(detail && detail.error ? detail.error : `HTTP ${res.status}`);
        }
        const payload = await res.json();
        if (cancelled) return;
        // Guard rail: the wire payload is already cloud-safe, but we re-run
        // toCloudSummary here so raw keys from a legacy adapter release can
        // never leak into the overview surface.
        setDecision(toCloudSummary(payload));
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err && err.message ? err.message : '未知错误');
        setStatus('error');
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [scopeReady, scopeUser, scopeVerified]); // verified: legacy device-only slots were adopted

  const completeness = useMemo(() => {
    if (!decision || !decision.completeness) return null;
    if (typeof decision.completeness === 'string') return decision.completeness;
    if (typeof decision.completeness.level === 'string') return decision.completeness.level;
    return null;
  }, [decision]);

  const focus = decision?.topFocus?.title || null;
  const decisions = Array.isArray(decision?.decisions) ? decision.decisions : [];

  const navigate = useCallback(
    (section) => {
      if (typeof onNavigate === 'function') onNavigate(section);
    },
    [onNavigate],
  );

  return (
    <div>
      <section style={CARD} aria-label="今日焦点摘要">
        <h2 style={CARD_TITLE}>今日焦点</h2>
        {status === 'loading' ? (
          <p style={META}>正在读取今日简报…</p>
        ) : status === 'error' ? (
          <p style={META}>简报读取失败：{error}</p>
        ) : focus ? (
          <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{focus}</p>
        ) : (
          <p style={META}>尚未生成今日焦点。</p>
        )}
      </section>

      <section style={CARD} aria-label="AI 今日决策摘要">
        <h2 style={CARD_TITLE}>今日决策摘要</h2>
        {decisions.length === 0 ? (
          <p style={META}>今日决策尚未生成。</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text)', fontSize: 13.5, lineHeight: 1.7 }}>
            {decisions.slice(0, 4).map((d) => (
              <li key={d.category || d.title}>
                <strong style={{ fontWeight: 600 }}>{d.title || d.category}</strong>
                {d.action ? ` · ${d.action}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section style={CARD} aria-label="数据完整度">
        <h2 style={CARD_TITLE}>数据完整度</h2>
        <p style={{ margin: 0, fontSize: 13.5 }}>{describeCompleteness(completeness)}</p>
        {authorization ? (
          <p style={{ ...META, marginTop: 6 }}>
            健康授权已保存在本地，不会上传原始样本。
          </p>
        ) : (
          <p style={{ ...META, marginTop: 6 }}>
            尚未记录健康授权状态。请前往 Life Reason 完成基线设置。
          </p>
        )}
      </section>

      <section style={CARD} aria-label="快捷导航">
        <h2 style={CARD_TITLE}>快捷导航</h2>
        <div style={LINK_ROW} role="group" aria-label="健康工作区快捷入口">
          <button
            type="button"
            style={QUICK_LINK}
            onClick={() => navigate('reason')}
            aria-label="打开 Life Reason 分区"
            title="Life Reason"
          >
            Life Reason →
          </button>
          <button
            type="button"
            style={QUICK_LINK}
            onClick={() => navigate('signals')}
            aria-label="打开 Signals 分区"
            title="Signals"
          >
            Signals →
          </button>
          <button
            type="button"
            style={QUICK_LINK}
            onClick={() => navigate('nutrition')}
            aria-label="打开 Nutrition 分区"
            title="Nutrition"
          >
            Nutrition →
          </button>
          <button
            type="button"
            style={QUICK_LINK}
            onClick={() => navigate('protocols')}
            aria-label="打开 Protocols 分区"
            title="Protocols"
          >
            Protocols →
          </button>
          <button
            type="button"
            style={QUICK_LINK}
            onClick={() => navigate('review')}
            aria-label="打开 Review 分区"
            title="Review"
          >
            Review →
          </button>
        </div>
      </section>
    </div>
  );
}
