// Scratch browser harness for WEB-P2-001 (not committed). Renders the real
// TodayCommandCenter with synthetic responses built by the real adapters.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import TodayCommandCenter from 'WEB/components/today/TodayCommandCenter.jsx';
import { buildCloudSafeDecision } from 'WEB/lib/life-horizon-adapter.js';
import { buildCloudSafeDecisionV2 } from 'WEB/lib/life-horizon-v2-adapter.js';
import zh from 'WEB/messages/zh-CN.json';
import en from 'WEB/messages/en.json';

const params = new URLSearchParams(location.search);
const scenario = params.get('scenario') || 'v2-unavailable';
const locale = params.get('locale') === 'en' ? 'en' : 'zh-CN';
const base = { date: '2026-12-13', timezone: 'Asia/Shanghai', now: '2026-12-13T01:00:00Z' };
const block = (h, kind = 'meeting') => ({ kind, start: `2026-12-13T${h}:00:00+08:00`, end: `2026-12-13T${h}:45:00+08:00` });
const focus60 = { kind: 'focus', start: '2026-12-13T09:00:00+08:00', end: '2026-12-13T10:00:00+08:00' };

const v2 = (input) => ({ ...buildCloudSafeDecisionV2({ ...base, ...input }), status: 'persisted', epoch: 1, generatedAt: '2026-12-13T01:00:00Z' });
const scenarios = {
  'v2-unavailable': { v2: v2({}) },
  'v2-empty': { v2: v2({ schedule: { blocks: [] } }) },
  'v2-focus60': { v2: v2({ schedule: { blocks: [focus60] } }) },
  'v2-partial0': { v2: v2({ schedule: { blocks: [{ kind: 'focus', start: '09:00', end: '10:00' }] } }) },
  'v2-events3': { v2: v2({ schedule: { blocks: [focus60, block(13), block(15)] } }) },
  'v1-fallback': { v2: null, v1: buildCloudSafeDecision(base) },
  'error-no-data': { v2: null, v1: null },
};
const s = scenarios[scenario];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
window.__requests = [];
window.fetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : {};
  window.__requests.push({ url: String(url), action: body.action || null });
  if (url === '/api/life-horizon/v2') {
    if (!s.v2) return json({ ok: false, error: 'feedback_unavailable' }, 503);
    if (body.action === 'state') return json({ available: true, ownerScope: 'owner-test', epoch: 1, serverNow: '2026-12-13T01:00:00Z' });
    if (body.action === 'generate') return json(s.v2);
    if (body.action === 'read') return json({ value: null, receivedAt: null, targetRevision: 0 });
  }
  if (url === '/api/life-horizon/daily-decision') {
    if (!s.v1) return json({ error: 'daily_decision_failed' }, 500);
    return json(s.v1);
  }
  return json({ error: 'unexpected_request' }, 599);
};
document.title = `WEB-P2-001 harness · ${scenario} · ${locale}`;
createRoot(document.getElementById('root')).render(
  <IntlProvider locale={locale} messages={locale === 'en' ? en : zh} timeZone="Asia/Shanghai" onError={(e) => { window.__intlErrors = (window.__intlErrors || 0) + 1; console.warn(e.message); }}>
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)' }}>
      <TodayCommandCenter />
    </div>
  </IntlProvider>,
);
