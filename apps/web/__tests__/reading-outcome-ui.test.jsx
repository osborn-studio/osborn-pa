// @vitest-environment jsdom
// Reader labels (knowledge loop item 9): before/after buttons, the blind labelling mode hiding
// Brain's verdict until the before label, and the list badge hidden in labelling mode.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import ReadingOutcome from '../components/knowledge/ReadingOutcome.jsx';
import { VerdictBadge } from '../components/knowledge/VerdictBadge.jsx';
import { LABELLING_KEY, SEEN_KEY, markVerdictSeen } from '../components/knowledge/useLabellingMode.js';
import { setScope, storageKey, durableStorageKey, _resetScopeForTests } from '../lib/local/scope.js';
import { _configureSessionScopeForTests } from '../lib/local/session-scope.js';

// Labelling state is stored per signed-in user (design §3.7): `pa.reader.labelling:<uid>`.
const USER = '11111111-1111-4111-8111-111111111111';
const LKEY = storageKey(LABELLING_KEY, USER), SKEY = durableStorageKey(SEEN_KEY, USER); // exposure history is durable per user

let host, root, calls;
const reply = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
function stubFetch(handler) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { const body = JSON.parse(init.body); calls.push(body); return handler(body); }));
}
const counts = { before: 0, after: 0, paired_blind: 0 };
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); _resetScopeForTests(); _configureSessionScopeForTests({ auth: null }); setScope({ userId: USER, verified: true }); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const click = el => act(async () => { el.click(); await new Promise(r => setTimeout(r, 0)); });
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent.includes(text));

it('asks for a before label first, records it blind in labelling mode, then shows the after choices', async () => {
  localStorage.setItem(LKEY, 'on');
  let outcome = null;
  stubFetch(body => {
    if (body.action === 'before') outcome = { before_label: body.label, before_blind: body.blind, after_label: null, after_flags: [] };
    if (body.action === 'after') outcome = { ...outcome, after_label: body.label, after_flags: body.flags };
    return reply({ ok: true, outcome, counts: { ...counts, before: outcome ? 1 : 0 } });
  });
  const onChange = vi.fn();
  await act(async () => root.render(<ReadingOutcome savedId="s1" onChange={onChange} />));
  await flush();
  expect(calls[0]).toEqual({ action: 'get', saved_id: 's1' });
  expect(host.textContent).toContain('读前判断');
  expect(button('读后')).toBeUndefined();
  await click(button('略读'));
  expect(calls.at(-1)).toEqual({ action: 'before', saved_id: 's1', label: 'skim', blind: true });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ before_label: 'skim' }));
  expect(host.textContent).toContain('读前：略读');
  await click(button('采取了行动'));
  await click(button('有用'));
  expect(calls.at(-1)).toEqual({ action: 'after', saved_id: 's1', label: 'useful', flags: ['action_taken'] });
  expect(host.querySelector('[aria-pressed="true"]').textContent).toContain('有用');
  // Once an outcome exists, a flag change is saved immediately with that outcome.
  await click(button('改变了看法'));
  expect(calls.at(-1)).toEqual({ action: 'after', saved_id: 's1', label: 'useful', flags: ['action_taken', 'changed_view'] });
});

it('a cold article load snapshots the blind mode once the per-user preference resolves (design §3.7)', async () => {
  _resetScopeForTests();
  let answer;
  const auth = { getUser: () => new Promise((resolve) => { answer = () => resolve({ data: { user: { id: USER } }, error: null }); }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) };
  _configureSessionScopeForTests({ auth });
  localStorage.setItem(LKEY, 'on');
  stubFetch(body => reply({ ok: true, outcome: body.action === 'before' ? { before_label: body.label, before_blind: body.blind, after_label: null, after_flags: [] } : null, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s30" />));
  await flush();
  answer(); await flush(); await flush();
  await click(button('略读'));
  expect(calls.at(-1)).toMatchObject({ action: 'before', label: 'skim', blind: true });
});

it('before labels and the mode toggle are disabled until the per-user labelling preference is readable', async () => {
  _resetScopeForTests();
  let answer;
  const auth = { getUser: () => new Promise((resolve) => { answer = () => resolve({ data: { user: { id: USER } }, error: null }); }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) };
  _configureSessionScopeForTests({ auth });
  localStorage.setItem(LKEY, 'on');
  stubFetch(() => reply({ ok: true, outcome: null, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s31" />));
  await flush(); // the outcome API already answered; the session lookup has not
  expect(button('略读').disabled).toBe(true);
  expect(host.querySelector('input[type="checkbox"]').disabled).toBe(true);
  answer(); await flush(); await flush();
  expect(button('略读').disabled).toBe(false);
  expect(host.querySelector('input[type="checkbox"]').disabled).toBe(false);
  await click(button('略读'));
  expect(calls.at(-1)).toMatchObject({ action: 'before', label: 'skim', blind: true });
});

it('records blind=false outside labelling mode and links to the report', async () => {
  stubFetch(body => reply({ ok: true, outcome: body.action === 'before' ? { before_label: body.label, before_blind: body.blind, after_label: null, after_flags: [] } : null, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s2" />));
  await flush();
  await click(button('值得读'));
  expect(calls.at(-1)).toMatchObject({ action: 'before', label: 'worth_reading', blind: false });
  expect(host.querySelector('a[href="/knowledge/outcomes"]')).not.toBeNull();
});

it('shows a refusal without losing the existing label', async () => {
  stubFetch(body => body.action === 'get'
    ? reply({ ok: true, outcome: { before_label: 'skip', before_blind: true, after_label: null, after_flags: [] }, counts })
    : reply({ error: { code: 'OUTCOME_UNAVAILABLE' } }, 503));
  await act(async () => root.render(<ReadingOutcome savedId="s3" />));
  await flush();
  await click(button('没用'));
  expect(host.querySelector('[role="alert"]').textContent).toMatch(/未保存/);
  expect(host.textContent).toContain('读前：不读');
});

it('hides list and plan verdict badges in labelling mode', async () => {
  const machine = { state: 'published', score: 75, verdict: 'read', label: '值得精读' };
  await act(async () => root.render(<VerdictBadge machine={machine} />));
  expect(host.querySelector('[data-verdict]')).not.toBeNull();
  await act(async () => { localStorage.setItem(LKEY, 'on'); window.dispatchEvent(new Event('pa-labelling-mode')); });
  expect(host.querySelector('[data-verdict]')).toBeNull();
});

it('ReadingPanel hides the verdict strip and cloud analysis until the article is labelled in labelling mode', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('components/knowledge/ReadingPanel.jsx', 'utf8'); // vitest runs from apps/web
  expect(src).toMatch(/const verdictHidden = machineEnabled && \(labelling \|\| !labellingReady\) && !\(outcome\?\.before_label \|\| outcome\?\.after_label\)/);
  expect(src).toMatch(/machineEnabled && !verdictHidden && <MachineAnalysis/);
  expect(src).toMatch(/\{machineEnabled && <ReadingOutcome key=\{article\.id\} savedId=\{article\.id\} onChange=\{setOutcome\} \/>\}\n\s+\{!verdictHidden && <VerdictStrip/);
});

it('renders the calibration report with progress and the insufficient-sample note', async () => {
  const { default: OutcomeReport } = await import('../components/knowledge/OutcomeReport.jsx');
  const { buildOutcomeReport } = await import('../app/api/lib/knowledge/outcome-report.js');
  const report = buildOutcomeReport([{ before_label: 'skim', before_blind: true, before_verdict: { state: 'published', conclusion: 'defer', values: [2, 2, 2, 2, 2, 2, 2, 2] }, after_label: 'useful', after_flags: [] }]);
  stubFetch(body => reply({ report }));
  await act(async () => root.render(<OutcomeReport />));
  await flush();
  expect(calls[0]).toEqual({ action: 'report' });
  expect(host.textContent).toContain('盲标成对 1 / 20');
  expect(host.textContent).not.toContain('过快未计入');
  expect(host.querySelector('[role="note"]').textContent).toMatch(/样本不足/);
  expect(host.textContent).toContain('相关性');
});


it('does not record a label as blind when the verdict was already shown for that article', async () => {
  localStorage.setItem(LKEY, 'on');
  markVerdictSeen('s4');
  expect(JSON.parse(localStorage.getItem(SKEY))).toContain('s4');
  stubFetch(body => reply({ ok: true, outcome: body.action === 'before' ? { before_label: body.label, before_blind: body.blind, after_label: null, after_flags: [] } : null, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s4" />));
  await flush();
  await click(button('值得读'));
  expect(calls.at(-1)).toMatchObject({ action: 'before', blind: false });
});

it('does not record a label as blind when labelling mode was turned on after opening the article', async () => {
  stubFetch(body => reply({ ok: true, outcome: body.action === 'before' ? { before_label: body.label, before_blind: body.blind, after_label: null, after_flags: [] } : null, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s5" />));
  await flush();
  await click(host.querySelector('input[type="checkbox"]'));
  await click(button('略读'));
  expect(calls.at(-1)).toMatchObject({ action: 'before', blind: false });
});

it('marks an article verdict as seen when a badge for it is shown', async () => {
  const machine = { state: 'published', score: 75, verdict: 'read', label: '值得精读' };
  await act(async () => root.render(<VerdictBadge machine={machine} savedId="s6" />));
  expect(JSON.parse(localStorage.getItem(SKEY))).toContain('s6');
});

it('never shows or marks a verdict as seen when a badge mounts with labelling mode already on', async () => {
  localStorage.setItem(LKEY, 'on');
  const machine = { state: 'published', score: 75, verdict: 'read', label: '值得精读' };
  await act(async () => root.render(<VerdictBadge machine={machine} savedId="s7" />));
  expect(host.querySelector('[data-verdict]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(SKEY) || '[]')).not.toContain('s7');
});

it('ignores a label response that arrives after the article was closed', async () => {
  let release;
  stubFetch(body => body.action === 'get'
    ? reply({ ok: true, outcome: null, counts })
    : new Promise(r => { release = () => r(reply({ ok: true, outcome: { before_label: 'skim', before_blind: false, after_label: null, after_flags: [] }, counts })); }));
  const onChange = vi.fn();
  await act(async () => root.render(<ReadingOutcome savedId="s8" onChange={onChange} />));
  await flush();
  onChange.mockClear();
  await act(async () => { button('略读').click(); });
  await act(async () => root.render(<div />));
  await act(async () => { release(); await new Promise(r => setTimeout(r, 0)); });
  expect(onChange).not.toHaveBeenCalled();
});

it('reloads the stored outcome when a before label was already committed', async () => {
  let gets = 0;
  stubFetch(body => {
    if (body.action === 'get') return reply({ ok: true, outcome: gets++ ? { before_label: 'skim', before_blind: true, after_label: null, after_flags: [] } : null, counts });
    return reply({ error: { code: 'OUTCOME_BEFORE_IMMUTABLE' } }, 409);
  });
  const onChange = vi.fn();
  await act(async () => root.render(<ReadingOutcome savedId="s9" onChange={onChange} />));
  await flush();
  await click(button('略读'));
  await flush();
  expect(calls.at(-1)).toEqual({ action: 'get', saved_id: 's9' });
  expect(host.textContent).toContain('读前：略读');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ before_label: 'skim' }));
});

it('hides an analysis-derived search snippet in labelling mode and marks it seen when shown', async () => {
  const { default: ListItem } = await import('../components/knowledge/ListItem.jsx');
  const article = { id: 's10', url: 'https://example.com/a', title: 'A', created_at: new Date().toISOString(), tags: [],
    search: { fields: ['analysis'], snippet: 'Brain 认为值得精读' } };
  const noop = () => {};
  localStorage.setItem(LKEY, 'on');
  await act(async () => root.render(<ListItem article={article} onClick={noop} onToggleRead={noop} onToggleStar={noop} />));
  expect(host.textContent).not.toContain('Brain 认为值得精读');
  expect(JSON.parse(localStorage.getItem(SKEY) || '[]')).not.toContain('s10');
  await act(async () => { localStorage.setItem(LKEY, 'off'); window.dispatchEvent(new Event('pa-labelling-mode')); });
  expect(host.textContent).toContain('Brain 认为值得精读');
  expect(JSON.parse(localStorage.getItem(SKEY))).toContain('s10');
});

it('restores the saved flags when a flag change fails to save', async () => {
  stubFetch(body => body.action === 'get'
    ? reply({ ok: true, outcome: { before_label: 'skim', before_blind: true, after_label: 'useful', after_flags: [] }, counts })
    : reply({ error: { code: 'OUTCOME_UNAVAILABLE' } }, 503));
  await act(async () => root.render(<ReadingOutcome savedId="s11" />));
  await flush();
  await click(button('采取了行动'));
  expect(host.querySelector('[role="alert"]').textContent).toMatch(/未保存/);
  expect(button('采取了行动').getAttribute('aria-checked')).toBe('false');
});

it('reports a failed load with a retry instead of offering fresh labels', async () => {
  let gets = 0;
  stubFetch(body => gets++ === 0
    ? reply({ error: { code: 'OUTCOME_UNAVAILABLE' } }, 503)
    : reply({ ok: true, outcome: { before_label: 'skip', before_blind: true, after_label: 'neutral', after_flags: [] }, counts }));
  await act(async () => root.render(<ReadingOutcome savedId="s12" />));
  await flush();
  expect(host.querySelector('[role="alert"]').textContent).toMatch(/读取失败/);
  expect(button('值得读')).toBeUndefined();
  expect(button('有用')).toBeUndefined();
  await click(button('重试'));
  await flush();
  expect(host.textContent).toContain('读前：不读');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('a /knowledge?labelling=on link turns labelling mode on before any verdict is shown', async () => {
  window.history.pushState({}, '', '/knowledge?labelling=on');
  try {
    const machine = { state: 'published', score: 75, verdict: 'read', label: '值得精读' };
    await act(async () => root.render(<VerdictBadge machine={machine} savedId="s20" />));
    expect(host.querySelector('[data-verdict]')).toBeNull();
    expect(localStorage.getItem(LKEY)).toBe('on');
    expect(JSON.parse(localStorage.getItem(SKEY) || '[]')).not.toContain('s20');
  } finally { window.history.pushState({}, '', '/'); }
});

it('the calibration page offers a start-labelling entry that opens the Reader in labelling mode', async () => {
  const { default: OutcomeReport } = await import('../components/knowledge/OutcomeReport.jsx');
  stubFetch(() => reply({ error: { code: 'OUTCOME_UNAVAILABLE' } }, 503));
  await act(async () => root.render(<OutcomeReport />));
  await flush();
  const start = [...host.querySelectorAll('a')].find(a => a.textContent.includes('开始盲标'));
  expect(start?.getAttribute('href')).toBe('/knowledge?labelling=on');
});

it('consumes the labelling link once, so switching the mode off later sticks', async () => {
  window.history.pushState({}, '', '/knowledge?labelling=on&open=x');
  try {
    const machine = { state: 'published', score: 75, verdict: 'read', label: '值得精读' };
    await act(async () => root.render(<VerdictBadge machine={machine} savedId="s21" />));
    expect(localStorage.getItem(LKEY)).toBe('on');
    expect(window.location.search).toBe('?open=x');
    // The owner switches labelling off; a newly mounted consumer must not switch it back on.
    await act(async () => { localStorage.setItem(LKEY, 'off'); window.dispatchEvent(new Event('pa-labelling-mode')); });
    await act(async () => root.render(<><VerdictBadge machine={machine} savedId="s21" /><VerdictBadge machine={machine} savedId="s22" /></>));
    expect(localStorage.getItem(LKEY)).toBe('off');
    expect(host.querySelectorAll('[data-verdict]').length).toBe(2);
  } finally { window.history.pushState({}, '', '/'); }
});

it('says when an after label came too soon to count, and not once it counts', async () => {
  const before_at = '2026-10-09T06:00:00Z';
  let afterAt = '2026-10-09T06:00:03Z';
  stubFetch(body => reply({ ok: true, counts, outcome: body.action === 'get'
    ? { before_label: 'skim', before_blind: true, before_at, after_label: null, after_flags: [] }
    : { before_label: 'skim', before_blind: true, before_at, after_label: body.label, after_flags: body.flags, after_at: afterAt } }));
  await act(async () => root.render(<ReadingOutcome savedId="s30" />));
  await flush();
  await click(button('有用'));
  expect(host.querySelector('[data-too-quick]')?.textContent).toMatch(/不足 1 分钟/);
  afterAt = '2026-10-09T06:05:00Z';
  await click(button('一般'));
  expect(host.querySelector('[data-too-quick]')).toBeNull();
});

it('the calibration page shows how many pairs were too quick to count', async () => {
  const { default: OutcomeReport } = await import('../components/knowledge/OutcomeReport.jsx');
  const { buildOutcomeReport } = await import('../app/api/lib/knowledge/outcome-report.js');
  const report = buildOutcomeReport([{ before_label: 'skim', before_blind: true, before_at: '2026-10-09T06:00:00Z', before_verdict: null, after_label: 'useful', after_flags: [], after_at: '2026-10-09T06:00:02Z' }]);
  stubFetch(() => reply({ report }));
  await act(async () => root.render(<OutcomeReport />));
  await flush();
  expect(host.textContent).toContain('盲标成对 0 / 20');
  expect(host.textContent).toContain('过快未计入 1');
});
