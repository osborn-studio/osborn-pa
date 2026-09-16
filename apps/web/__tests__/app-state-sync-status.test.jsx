// @vitest-environment jsdom
// Real components + real sync transport; only fetch and decorative lib exports are stubbed.
import React, { act, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import MilestoneView from '../components/MilestoneView.jsx';
import ProjectPriorityMatrix from '../components/ProjectPriorityMatrix.jsx';
import { useAppStateSyncStatus } from '../lib/use-app-state-sync-status.js';

// Shared JSX-in-.js icons/styles are outside this test's UI contract.
vi.mock('../components/lib', () => ({
  I: new Proxy({}, { get: () => () => null }), S: {},
  toLocalDateString: value => value || null,
  ld: async (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') ?? fallback,
  sv: async (key, value) => localStorage.setItem(key, JSON.stringify(value)),
}));
vi.mock('../components/GanttView', () => ({ default: () => null }));

const FAILED = '云同步未完成，请检查登录或网络';
const LOADING = '正在加载云端数据…';
const PENDING = '云同步中…';
const SYNCED = '云同步已完成';
const cases = [
  ['milestones', MilestoneView, 'humaner_milestones', { id: 'one', name: 'Retained milestone', status: 'upcoming', date: '', note: '' }, '[title="切换状态"]'],
  ['matrix', ProjectPriorityMatrix, 'tidecal:project-priority-v2', { id: 'one', title: 'Retained project', status: 'active', importanceManual: 50, urgencyManual: 35, stakeholders: [] }, '[aria-label="归档 Retained project"]'],
];
let root, host, reads, writes;
const render = async node => act(async () => root.render(node));
const click = async selector => act(async () => {
  const button = host.querySelector(selector);
  expect(button).not.toBeNull();
  button.click();
});
const status = () => host.querySelector('[role="status"]');
const settle = async (operation, ok, value = null) => act(async () => {
  operation.resolve({ ok, json: async () => ({ value }) });
});
function seed(key, item) {
  localStorage.setItem(key, JSON.stringify([item]));
  localStorage.setItem(`${key}:cloudmerged`, 'true');
}
async function finishHydrationSave() {
  // Preserve the matrix's existing post-hydration PUT; milestone has no such PUT.
  if (writes.length) await settle(writes.at(-1), false);
}
beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const cache = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
  });
  reads = []; writes = [];
  vi.stubGlobal('fetch', vi.fn((url, options = {}) => new Promise(resolve => {
    (options.method === 'PUT' ? writes : reads).push({ resolve, url, options });
  })));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

for (const [name, Component, key, item, edit] of cases) describe(`${name} cloud status`, () => {
  it('keeps the full union visible when consolidation fails', async () => {
    localStorage.setItem(key, JSON.stringify([item]));
    const cloudItem = { ...item, id: 'cloud-only', name: 'Cloud milestone', title: 'Cloud project' };
    await render(<Component />);
    await settle(reads[0], true, [cloudItem]);
    expect(status()?.textContent).toBe(LOADING);
    await settle(writes[0], false);
    await finishHydrationSave();
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).toContain(item.name || item.title);
    expect(host.textContent).toContain(item.name ? cloudItem.name : cloudItem.title);
    expect(localStorage.getItem(`${key}:cloudmerged`)).toBeNull();
  });

  it('does not claim local durability when cache writes fail and cloud PUT fails', async () => {
    seed(key, item);
    await render(<Component />);
    await settle(reads[0], true, [item]);
    if (writes.length) await settle(writes.at(-1), true);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await click(edit);
    await settle(writes.at(-1), false);
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).not.toMatch(/已保存到本地|自动重试|离线保存/);
    expect(host.textContent).toContain(item.name || item.title);
  });

  it('renders failed fetch and failed PUT without losing items, then recovers on a successful edit', async () => {
    seed(key, item);
    await render(<Component />);
    expect(status()?.textContent).toBe(LOADING);
    expect(status().getAttribute('aria-live')).toBe('polite');
    await settle(reads[0], false);
    await finishHydrationSave();
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).toContain(item.name || item.title);
    await click(edit);
    expect(status()?.textContent).toBe(PENDING);
    await settle(writes.at(-1), false);
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).toContain(item.name || item.title);
    await click(edit);
    await settle(writes.at(-1), true);
    expect(status()?.textContent).toBe(SYNCED);
    expect(host.textContent).toContain(item.name || item.title);
    expect(host.textContent).not.toMatch(/已保存到本地|自动重试|离线保存/);
  });

  it('does not let an older successful PUT clear a newer failed intent', async () => {
    seed(key, item);
    await render(<Component />);
    await settle(reads[0], true, [item]);
    if (writes.length) await settle(writes.at(-1), true);
    await click(edit); const older = writes.at(-1);
    await click(edit); const newer = writes.at(-1);
    expect(newer).not.toBe(older);
    await settle(newer, false);
    expect(status()?.textContent).toBe(FAILED);
    await settle(older, true);
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).toContain(item.name || item.title);
  });

  it('ignores stale StrictMode load completion and preserves the current list and failure', async () => {
    seed(key, item);
    await render(<StrictMode><Component /></StrictMode>);
    expect(reads).toHaveLength(2);
    await settle(reads[1], false);
    await finishHydrationSave();
    expect(status()?.textContent).toBe(FAILED);
    const writeCount = writes.length;
    await settle(reads[0], true, [{ ...item, name: 'Stale replacement', title: 'Stale replacement' }]);
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).toContain(item.name || item.title);
    expect(host.textContent).not.toContain('Stale replacement');
    expect(writes).toHaveLength(writeCount);
  });

  it.each(['load', 'save'])('cleans up pending %s on unmount', async phase => {
    seed(key, item);
    await render(<Component />);
    let old = reads[0];
    if (phase === 'save') {
      await settle(old, true, [item]);
      if (writes.length) await settle(writes.at(-1), true);
      await click(edit); old = writes.at(-1);
    }
    await act(async () => root.unmount()); root = null;
    expect(host.textContent).toBe('');
    const count = writes.length;
    await settle(old, true, [item]);
    expect(host.textContent).toBe('');
    expect(writes).toHaveLength(count);
    root = createRoot(host);
    await render(<Component />);
    await settle(reads.at(-1), false);
    await finishHydrationSave();
    expect(status()?.textContent).toBe(FAILED);
  });
});

it('invalidates a previous completion at intent time before subsequent effect work', async () => {
  let sync;
  function Harness() {
    sync = useAppStateSyncStatus();
    return <p role="status">{sync.syncMessage}</p>;
  }
  await render(<Harness />);
  let previous, current;
  await act(async () => { previous = sync.beginSync(); });
  await act(async () => { current = sync.beginSync(); previous(true); });
  expect(status().textContent).toBe(PENDING);
  await act(async () => { current(false); previous(true); });
  expect(status().textContent).toBe(FAILED);
});

it('invalidates hook completions across StrictMode cleanup and final unmount', async () => {
  const completions = [];
  const renders = [];
  function Harness() {
    const sync = useAppStateSyncStatus();
    useEffect(() => { completions.push(sync.beginSync()); }, [sync.beginSync]);
    renders.push(sync.syncStatus);
    return <p role="status">{sync.syncMessage}</p>;
  }
  await render(<StrictMode><Harness /></StrictMode>);
  expect(completions).toHaveLength(2);
  await act(async () => completions[1](false));
  await act(async () => completions[0](true));
  expect(status().textContent).toBe(FAILED);
  await act(async () => root.unmount()); root = null;
  const count = renders.length;
  await act(async () => completions[1](true));
  expect(renders).toHaveLength(count);
  expect(host.textContent).toBe('');
});
