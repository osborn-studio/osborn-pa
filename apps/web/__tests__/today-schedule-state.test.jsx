// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TodayCommandCenter from '../components/today/TodayCommandCenter.jsx';
import { getTZ } from '../components/lib';
import { buildCloudSafeDecision } from '../lib/life-horizon-adapter.js';
import { buildCloudSafeDecisionV2 } from '../lib/life-horizon-v2-adapter.js';
import zh from '../messages/zh-CN.json';
import en from '../messages/en.json';

vi.mock('../components/KnowledgeBriefing', () => ({ default: () => null }));
// components/lib.js also contains JSX icons outside Vitest's .js JSX transform.
vi.mock('../components/lib', () => ({ getTZ: vi.fn() }));

const context = { date: '2026-03-08', timezone: 'America/Los_Angeles', now: '2026-03-08T16:00:00Z' };
const focusBlock = { kind: 'focus', start: '2026-03-08T01:30:00-08:00', end: '2026-03-08T03:30:00-07:00' };
const v2Url = '/api/life-horizon/v2';
const v1Url = '/api/life-horizon/daily-decision';
const unavailable = '暂未取得可用的日程数据，可打开 Workspace 查看。';

function v2Payload(schedule) {
  return { ...buildCloudSafeDecisionV2({ ...context, schedule }), generatedAt: context.now };
}

let host, root, api, request;
beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  getTZ.mockReturnValue(context.timezone);
  api = { v2: v2Payload(), v1: null };
  request = vi.fn(async (url, options) => {
    if (url === v1Url) {
      return api.v1 ? Response.json(api.v1) : Response.json({ error: 'daily_decision_failed' }, { status: 500 });
    }
    if (url === v2Url) {
      const { action } = JSON.parse(options.body);
      if (action === 'state') {
        if (!api.v2) return Response.json({ ok: false, error: 'feedback_unavailable' }, { status: 503 });
        return Response.json({ available: true, ownerScope: 'owner-test', epoch: 1, serverNow: context.now });
      }
      if (action === 'generate') return Response.json(api.v2);
      if (action === 'read') return Response.json({ value: null, receivedAt: null, targetRevision: 0 });
    }
    throw new Error(`Unexpected request to ${url}`);
  });
  vi.stubGlobal('fetch', request);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  sessionStorage.clear();
  getTZ.mockReset();
  vi.unstubAllGlobals();
  for (const [url] of request.mock.calls) expect([v2Url, v1Url]).toContain(url);
});

async function render(locale = 'zh-CN') {
  await act(async () => root.render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : zh} timeZone={context.timezone}>
      <TodayCommandCenter />
    </NextIntlClientProvider>,
  ));
}

function scheduleSection() {
  const section = host.querySelector('section[aria-label="今日日程摘要"]');
  expect(section.querySelector('h2').textContent).toBe('今日日程摘要');
  expect(section.querySelector('a[href="/workspace"]')).not.toBeNull();
  return section;
}

function scheduleLine() {
  return scheduleSection().querySelector('p').textContent;
}

function errorBanner() {
  const banner = host.querySelector('[role="status"][aria-live="polite"]');
  expect(banner.textContent).toContain('简报生成失败');
  return banner;
}

async function retry() {
  const button = errorBanner().querySelector('button');
  expect(button.textContent).toBe('重试');
  const start = request.mock.calls.length;
  await act(async () => button.click());
  const calls = request.mock.calls.slice(start);
  expect(calls[0][0]).toBe(v2Url);
  expect(JSON.parse(calls[0][1].body).action).toBe('state');
  return calls.map(([url]) => url);
}

describe('TodayCommandCenter schedule section', () => {
  it('leaves a missing v2 source unknown', async () => {
    await render();
    expect(scheduleLine()).toBe(unavailable);
    expect(scheduleSection().textContent).not.toMatch(/\b0\s*个事件|可用专注|今日没有已记录的日程/);
  });

  it('reports an explicitly empty v2 schedule without zero focus minutes', async () => {
    api.v2 = v2Payload({ blocks: [] });
    await render();
    expect(scheduleLine()).toBe('今日没有已记录的日程。');
  });

  it('shows the measured focus duration as recorded', async () => {
    api.v2 = v2Payload({ blocks: [focusBlock] });
    await render();
    expect(scheduleLine()).toBe('今日 1 个事件 · 已记录专注 60 分钟');
    expect(scheduleSection().textContent).not.toContain('可用专注');
  });

  it('does not infer a free day from an invalid v2 block', async () => {
    api.v2 = v2Payload({ blocks: [{ kind: 'focus', start: '09:00', end: '10:00' }] });
    await render();
    expect(scheduleLine()).toBe('日程数据不完整，不能确认今天是否空闲。');
  });

  it('treats the real v1 fallback without a schedule as unavailable', async () => {
    api.v2 = null;
    api.v1 = buildCloudSafeDecision(context);
    await render();
    expect(request.mock.calls.map(([url]) => url)).toEqual([v2Url, v1Url]);
    expect(scheduleLine()).toBe(unavailable);
    expect(scheduleSection().textContent).not.toMatch(/\b0\s*个事件/);
  });

  it('keeps Workspace accessible on initial failure and renders a successful retry', async () => {
    api.v2 = null;
    await render();
    expect(request.mock.calls.map(([url]) => url)).toEqual([v2Url, v1Url]);
    expect(errorBanner().textContent).not.toContain('展示上次成功结果');
    expect(scheduleLine()).toBe('暂无可用日程信息。');

    api.v2 = v2Payload({ blocks: [focusBlock] });
    await retry();
    expect(host.textContent).not.toContain('简报生成失败');
    expect(scheduleLine()).toBe('今日 1 个事件 · 已记录专注 60 分钟');
  });

  it('recovers on retry after a v2 network error and a v1 timeout', async () => {
    request
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    await render();

    expect(request.mock.calls.map(([url]) => url)).toEqual([v2Url, v1Url]);
    expect(JSON.parse(request.mock.calls[0][1].body).action).toBe('state');
    expect(errorBanner().textContent).not.toContain('展示上次成功结果');
    const line = scheduleLine();
    expect(line).toBe('暂无可用日程信息。');
    expect(line).not.toMatch(/\d/);

    api.v2 = v2Payload({ blocks: [focusBlock] });
    await retry();
    expect(scheduleLine()).toBe('今日 1 个事件 · 已记录专注 60 分钟');
    expect(host.querySelector('[role="status"][aria-live="polite"]')).toBeNull();
  });

  it('keeps the last successful schedule after a failed refresh and failed retry', async () => {
    api.v2 = v2Payload({ blocks: [focusBlock] });
    await render();
    expect(scheduleLine()).toBe('今日 1 个事件 · 已记录专注 60 分钟');

    // Retry is only visible after an error. A timezone change refreshes the mounted brief.
    api.v2 = null;
    getTZ.mockReturnValue('UTC');
    await render();
    expect(await retry()).toEqual([v2Url, v1Url]);
    expect(errorBanner().textContent).toContain('展示上次成功结果');
    expect(scheduleLine()).toBe('今日 1 个事件 · 已记录专注 60 分钟');
  });

  it('uses English for an unavailable v2 schedule', async () => {
    await render('en');
    expect(scheduleLine()).toBe('No usable schedule data yet. Open Workspace to check.');
    expect(scheduleSection().textContent).not.toMatch(/scheduleUnavailable|today\.|0\s*events/i);
  });
});
