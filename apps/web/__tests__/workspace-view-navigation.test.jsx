// @vitest-environment jsdom
// Exercise the retained TideCalendar instance, not source-code patterns.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import TideCalendar from '../components/TideCalendar.jsx';

vi.mock('../components/lib', () => ({
  S: {}, I: new Proxy({}, { get: () => () => null }), SK: {}, COLS: [], TIMEZONES: [],
  ld: async (_key, fallback) => fallback, sv: () => {},
  todayStr: () => '2026-09-21', todayLabel: () => 'Today', setTZ: () => {}, getTZ: () => 'UTC',
}));
vi.mock('../components/GoalPriorityMatrix', () => ({ default: () => <div data-panel="priority" /> }));
vi.mock('../components/ProjectPriorityMatrix', () => ({ default: () => <div data-panel="matrix" /> }));
vi.mock('../components/HumanerDiary', () => ({ default: () => <div data-panel="diary" /> }));
vi.mock('../components/GoalBoard', () => ({ default: () => <div data-panel="board" /> }));
vi.mock('../components/WeekGridView', () => ({ default: () => <div data-panel="schedule" /> }));
vi.mock('../components/WeekScheduleView', () => ({ default: () => null }));
vi.mock('../components/MonthCalendarView', () => ({ default: () => null }));
vi.mock('../components/TaskPanel', () => ({ default: () => null }));
vi.mock('../components/MorningView', () => ({ default: () => <div data-panel="morning" /> }));
vi.mock('../components/EveningView', () => ({ default: () => null }));
vi.mock('../components/AppHeaderNav', () => ({ default: ({ onSearch }) => <button onClick={onSearch}>Search fixture</button> }));
vi.mock('../lib/local/repos/goal', () => ({ default: { getCachedGoals: async () => [], replaceGoals: async () => {} } }));
vi.mock('../lib/local/outbox', () => ({ default: {} }));

const navigate = vi.hoisted(() => vi.fn());
vi.mock('next/link', () => ({ default: ({href, children, ...props}) => <a {...props} href={href} onClick={event => {event.preventDefault(); navigate(href);}}>{children}</a> }));
let root, host;
const render = (queryView, surface = 'workspace') => act(async () => root.render(<TideCalendar surface={surface} queryView={queryView} />));
const click = node => act(async () => node.click());
const panel = name => host.querySelector(`[data-panel="${name}"]`);
const titleLink = name => [...host.querySelectorAll('[aria-label="模块导航"] a')].find(node => node.textContent === name);

beforeEach(() => {
  globalThis.React = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })));
  localStorage.clear();
  history.replaceState(null, '', '/workspace');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
});

it.each(['priority', 'matrix', 'diary'])('renders direct query view %s from page props', async view => {
  // Deliberately leave window.location without a query: the server prop is authoritative.
  await render(view);
  expect(panel(view)).not.toBeNull();
});

it('updates all three views on one mount, including restored history props', async () => {
  await render('priority');
  await click([...host.querySelectorAll('button')].find(node => node.textContent === 'Search fixture'));
  const input = host.querySelector('input[placeholder="搜索所有目标（含已归档）…"]');
  expect(input).not.toBeNull();
  for (const view of ['matrix', 'diary', 'matrix', 'priority', 'matrix', 'diary']) {
    await render(view);
    expect(panel(view)).not.toBeNull();
    expect(host.querySelector('input[placeholder="搜索所有目标（含已归档）…"]')).toBe(input);
    for (const other of ['priority', 'matrix', 'diary'].filter(value => value !== view)) expect(panel(other)).toBeNull();
  }
});

it.each([undefined, '', 'invalid', 'MATRIX'])('resets an existing view to workspace for %s', async query => {
  await render('diary');
  await render(query);
  expect(host.querySelector('.life-os-workspace-calendar-section')).not.toBeNull();
  expect(panel('diary')).toBeNull();
});

it('supports gantt and every other existing shell view', async () => {
  for (const [query, expected] of [['gantt', 'priority'], ['board', 'board'], ['schedule', 'schedule']]) {
    await render(query); expect(panel(expected)).not.toBeNull();
  }
  await render('workspace');
  expect(host.querySelector('.life-os-workspace-calendar-section')).not.toBeNull();
});

it('title navigation updates the route and returning to the previous sidebar URL works', async () => {
  await render('priority');
  await click(titleLink('要事矩阵'));
  expect(navigate).toHaveBeenLastCalledWith('/workspace?view=matrix');
  // App Router delivers the page for the requested href, preserving the mount.
  await render('matrix'); expect(panel('matrix')).not.toBeNull();
  await render('priority'); expect(panel('priority')).not.toBeNull();
  await click(titleLink('工作台'));
  expect(navigate).toHaveBeenLastCalledWith('/workspace');
  await render(undefined);
  expect(host.querySelector('.life-os-workspace-calendar-section')).not.toBeNull();
});

it.each([['goal', 'board'], ['calendar', 'schedule'], ['morning', 'morning']])('%s stays authoritative over query props', async (surface, expected) => {
  for (const view of ['priority', 'matrix', 'diary', undefined, 'gantt']) {
    await render(view, surface);
    expect(panel(expected)).not.toBeNull();
    expect(panel('diary')).toBeNull();
    expect(panel('matrix')).toBeNull();
    expect(titleLink('轻重缓急').getAttribute('href')).toBe('/workspace?view=priority');
  }
});
