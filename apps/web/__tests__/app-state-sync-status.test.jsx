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
  host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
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

  it('renders failed PUT after a verified read without losing items, then recovers on a successful edit', async () => {
    seed(key, item);
    await render(<Component />);
    expect(status()?.textContent).toBe(LOADING);
    expect(status().getAttribute('aria-live')).toBe('polite');
    await settle(reads[0], true, [item]);
    await finishHydrationSave();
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
    await click(edit);
    expect(writes).toHaveLength(writeCount);
    expect(status()?.textContent).toBe(FAILED);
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


// A stateful server makes accidental PUTs succeed and really replace the fixture.
// The fence must protect the unseen list even when the write endpoint is healthy.
function serverFixture(initial, readResponse, failPuts = 0) {
  const server = { value: structuredClone(initial), readable: false, requests: [] };
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    server.requests.push({ url, ...options, method: options.method || 'GET' });
    if (options.method === 'PUT') {
      if (failPuts-- > 0) return { ok: false, status: 503 };
      server.value = JSON.parse(options.body).value;
      return { ok: true, status: 200 };
    }
    return server.readable
      ? { ok: true, status: 200, json: async () => ({ value: structuredClone(server.value) }) }
      : readResponse();
  }));
  return server;
}
const methods = server => server.requests.map(request => request.method);
async function fill(selector, value) {
  await act(async () => {
    const input = host.querySelector(selector);
    expect(input).not.toBeNull();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function addItem(name) {
  if (name === 'matrix') {
    await fill('[placeholder="输入项目名称"]', 'Offline addition');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  } else {
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent.includes('新建')).click());
    await fill('[placeholder="里程碑名称"]', 'Offline addition');
    await fill('input[type="date"]', '2026-12-31');
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '保存').click());
  }
}
const failedReads = [
  ['503', () => ({ ok: false, status: 503 })],
  ['401', () => ({ ok: false, status: 401 })],
  ['invalid JSON', () => ({ ok: true, status: 200, json: async () => JSON.parse('{') })],
  ['missing value DTO', () => ({ ok: true, status: 200, json: async () => ({ error: 'bad DTO' }) })],
  ['null DTO', () => ({ ok: true, status: 200, json: async () => null })],
  ['non-array value', () => ({ ok: true, status: 200, json: async () => ({ value: { id: 'unseen' } }) })],
  ['primitive value', () => ({ ok: true, status: 200, json: async () => ({ value: 'unseen' }) })],
];
for (const [name, Component, key, item, edit] of cases) describe(`${name} verified-read fence`, () => {
  describe.each(['empty', 'local', 'already merged'])('%s cache', cache => {
    it.each(failedReads)('%s leaves the server unchanged through hydration and user edits', async (_, response) => {
      const remote = [{ ...item, id: 'remote-only', name: 'Unseen milestone', title: 'Unseen project' }];
      if (cache !== 'empty') localStorage.setItem(key, JSON.stringify([item]));
      if (cache === 'already merged') localStorage.setItem(`${key}:cloudmerged`, 'true');
      const raw = localStorage.getItem(key);
      const flag = localStorage.getItem(`${key}:cloudmerged`);
      const server = serverFixture(remote, response);
      await render(<Component />);
      expect.soft(methods(server)).toEqual(['GET']);
      expect.soft(server.value).toEqual(remote);
      expect.soft(status()?.textContent).toBe(FAILED);
      expect.soft(localStorage.getItem(key)).toBe(raw);
      expect.soft(localStorage.getItem(`${key}:cloudmerged`)).toBe(flag);
      if (cache !== 'empty') expect(host.textContent).toContain(item.name || item.title);
      else if (name === 'matrix') expect(host.querySelectorAll('[aria-label^="归档 "]')).toHaveLength(0);
      else expect(host.textContent).toContain('还没有里程碑');

      if (cache !== 'empty') await click(edit);
      else await addItem(name);
      expect.soft(methods(server)).toEqual(['GET']);
      expect.soft(server.value).toEqual(remote);
      expect.soft(status()?.textContent).toBe(FAILED);
      expect.soft(status()?.getAttribute('aria-live')).toBe('polite');
      expect.soft(localStorage.getItem(`${key}:cloudmerged`)).toBe(flag);
      const cached = JSON.parse(localStorage.getItem(key));
      if (cache === 'empty') expect(cached.some(entry => (entry.name || entry.title) === 'Offline addition')).toBe(true);
      else expect(cached[0].status).toBe(name === 'matrix' ? 'archived' : 'active');
      expect(host.textContent).not.toMatch(/已保存到本地|自动重试|离线保存/);
      // Additional work in the same mount never retries GET or gains permission.
      await addItem(name);
      expect.soft(methods(server)).toEqual(['GET']);
      expect.soft(server.value).toEqual(remote);
      expect.soft(status()?.textContent).toBe(FAILED);
    });
  });

  it('remounts with a usable GET and recovers the remote/local-only union', async () => {
    const remote = [{ ...item, id: 'remote-only', name: 'Cloud milestone', title: 'Cloud project' }];
    localStorage.setItem(key, JSON.stringify([item]));
    const server = serverFixture(remote, () => ({ ok: false, status: 503 }));
    await render(<Component />);
    await addItem(name);
    expect.soft(methods(server)).toEqual(['GET']);
    expect.soft(server.value).toEqual(remote);
    expect.soft(status()?.textContent).toBe(FAILED);
    const local = JSON.parse(localStorage.getItem(key));
    expect(localStorage.getItem(`${key}:cloudmerged`)).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    server.readable = true;
    await render(<Component />);
    expect(status()?.textContent).toBe(SYNCED);
    expect(new Set(server.value.map(entry => entry.id))).toEqual(new Set([...local, ...remote].map(entry => entry.id)));
    expect(server.value.find(entry => entry.id === 'remote-only')).toEqual(remote[0]);
    expect(host.textContent).toContain('Offline addition');
    expect(host.textContent).toContain(item.name || item.title);
    expect(host.textContent).toContain(item.name ? remote[0].name : remote[0].title);
    expect(methods(server)).toEqual(name === 'matrix' ? ['GET', 'GET', 'PUT', 'PUT'] : ['GET', 'GET', 'PUT']);
    for (const request of server.requests.filter(request => request.method === 'PUT')) {
      expect(JSON.parse(request.body).value).toHaveLength(local.length + remote.length);
      expect(request.credentials).toBe('same-origin');
      expect(new Headers(request.headers).has('authorization')).toBe(false);
    }
    expect(localStorage.getItem(`${key}:cloudmerged`)).toBe('true');
  });

  it('allows the full union save after a usable GET but failed consolidation', async () => {
    const remote = [{ ...item, id: 'remote-only', name: 'Cloud milestone', title: 'Cloud project' }];
    localStorage.setItem(key, JSON.stringify([item]));
    const server = serverFixture(remote, null, 1);
    server.readable = true;
    await render(<Component />);
    expect(localStorage.getItem(`${key}:cloudmerged`)).toBeNull();
    if (name === 'matrix') {
      expect(methods(server)).toEqual(['GET', 'PUT', 'PUT']);
      expect(status()?.textContent).toBe(SYNCED);
      expect(server.value).toHaveLength(2);
    } else {
      expect(methods(server)).toEqual(['GET', 'PUT']);
      expect(status()?.textContent).toBe(FAILED);
      expect(server.value).toEqual(remote);
    }
    await click(edit);
    expect(status()?.textContent).toBe(SYNCED);
    expect(new Set(server.value.map(entry => entry.id))).toEqual(new Set([item.id, remote[0].id]));
    for (const request of server.requests.filter(request => request.method === 'PUT')) {
      expect(new Set(JSON.parse(request.body).value.map(entry => entry.id))).toEqual(new Set([item.id, remote[0].id]));
    }
    expect(localStorage.getItem(`${key}:cloudmerged`)).toBeNull();
  });

  it('does not claim local durability after unreadable GET and a cache quota failure', async () => {
    seed(key, item);
    const remote = [{ ...item, id: 'remote-only' }];
    const server = serverFixture(remote, () => ({ ok: false, status: 401 }));
    await render(<Component />);
    const raw = localStorage.getItem(key);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await click(edit);
    expect(methods(server)).toEqual(['GET']);
    expect(server.value).toEqual(remote);
    expect(localStorage.getItem(key)).toBe(raw);
    expect(status()?.textContent).toBe(FAILED);
    expect(host.textContent).not.toMatch(/已保存到本地|自动重试|离线保存/);
  });
});

// GET captures a snapshot at request time; successful deferred PUTs replace the
// server value. This reproduces the late-load loss, rather than just counting calls.
function deferredServerFixture(initial) {
  const server = { value: structuredClone(initial), reads: [], writes: [] };
  vi.stubGlobal('fetch', vi.fn((url, options = {}) => new Promise(resolve => {
    const snapshot = structuredClone(server.value);
    const operation = {
      url, options, settled: false,
      resolve(response) {
        operation.settled = true;
        if (options.method === 'PUT' && response.ok) server.value = JSON.parse(options.body).value;
        resolve(response);
      },
      snapshot,
    };
    (options.method === 'PUT' ? server.writes : server.reads).push(operation);
  })));
  return server;
}
async function finishServerWrites(server) {
  while (server.writes.some(operation => !operation.settled)) {
    await settle(server.writes.find(operation => !operation.settled), true);
  }
}
function createButton(name) {
  return name === 'matrix' ? host.querySelector('button[type="submit"]')
    : [...host.querySelectorAll('button')].find(button => button.textContent.includes('新建'));
}
async function attemptPendingAdd(name) {
  expect.soft(createButton(name).disabled).toBe(true);
  if (name === 'matrix') {
    await fill('[placeholder="输入项目名称"]', 'Offline addition');
    await act(async () => {
      const input = host.querySelector('[placeholder="输入项目名称"]');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      // jsdom does not implement Enter's native implicit form submission. Send
      // that submit event explicitly, also exercising programmatic submission.
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect.soft(host.querySelector('[placeholder="输入项目名称"]').value).toBe('Offline addition');
  } else {
    await act(async () => createButton(name).click());
    // Before the fix, the enabled control opens the modal and accepts an add.
    if (host.querySelector('[placeholder="里程碑名称"]')) {
      await fill('[placeholder="里程碑名称"]', 'Offline addition');
      await fill('input[type="date"]', '2026-12-31');
      await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '保存').click());
    }
    expect.soft(host.querySelector('[placeholder="里程碑名称"]')).toBeNull();
  }
}
for (const [name, Component, key, item, edit] of cases) describe(`${name} initial read settlement`, () => {
  describe.each(['empty', 'local', 'already merged'])('%s cache', cache => {
    it.each([true, false])('blocks pending intent and enables controls after GET success=%s', async ok => {
      const remote = [{ ...item, id: 'remote-only', name: 'Cloud milestone', title: 'Cloud project' }];
      if (cache !== 'empty') localStorage.setItem(key, JSON.stringify([item]));
      if (cache === 'already merged') localStorage.setItem(`${key}:cloudmerged`, 'true');
      const raw = localStorage.getItem(key);
      const flag = localStorage.getItem(`${key}:cloudmerged`);
      const server = deferredServerFixture(remote);
      await render(<Component />);
      await attemptPendingAdd(name);
      expect.soft(localStorage.getItem(key)).toBe(raw);
      expect.soft(localStorage.getItem(`${key}:cloudmerged`)).toBe(flag);
      expect.soft(server.writes).toHaveLength(0);
      expect.soft(server.value).toEqual(remote);
      expect.soft(status()?.textContent).toBe(LOADING);
      expect.soft(host.textContent).not.toContain('Offline addition');

      await settle(server.reads[0], ok, server.reads[0].snapshot);
      await finishServerWrites(server);
      expect(createButton(name).disabled).toBe(false);
      expect(status()?.textContent).toBe(ok ? SYNCED : FAILED);
      expect(host.textContent).not.toContain('Offline addition');
      if (name === 'matrix') expect(host.querySelector('[placeholder="输入项目名称"]').value).toBe('Offline addition');
      await addItem(name);
      const added = JSON.parse(localStorage.getItem(key)).find(entry => (entry.name || entry.title) === 'Offline addition');
      expect(added).toBeDefined();
      expect(host.textContent).toContain('Offline addition');
      if (ok) {
        expect(status()?.textContent).toBe(PENDING);
        expect(server.value.some(entry => entry.id === added.id)).toBe(false);
      }
      await finishServerWrites(server);
      // Exercise existing mutation controls after either load outcome.
      await click(name === 'matrix' ? '[aria-label="归档 Offline addition"]' : '[title="切换状态"]');
      await finishServerWrites(server);
      const cached = JSON.parse(localStorage.getItem(key));
      expect(cached.some(entry => entry.status === (name === 'matrix' ? 'archived' : 'active'))).toBe(true);
      expect(status()?.textContent).toBe(ok ? SYNCED : FAILED);
      if (ok) {
        expect(server.value).toEqual(cached);
        expect(server.value.find(entry => entry.id === 'remote-only')).toBeDefined();
      } else {
        expect(server.writes).toHaveLength(0);
        expect(server.value).toEqual(remote);
        expect(localStorage.getItem(`${key}:cloudmerged`)).toBe(flag);
      }
      expect(server.reads).toHaveLength(1);
      expect(host.textContent).not.toMatch(/已保存到本地|自动重试|离线保存/);
    });
  });

  it('keeps controls pending through consolidation, then enables edits after its failure', async () => {
    localStorage.setItem(key, JSON.stringify([item]));
    const remote = [{ ...item, id: 'remote-only' }];
    const server = deferredServerFixture(remote);
    await render(<Component />);
    await settle(server.reads[0], true, server.reads[0].snapshot);
    expect(server.writes).toHaveLength(1);
    await attemptPendingAdd(name);
    expect(localStorage.getItem(key)).toBe(JSON.stringify([item]));
    expect(server.writes).toHaveLength(1);
    expect(status()?.textContent).toBe(LOADING);
    await settle(server.writes[0], false);
    await finishServerWrites(server);
    expect(createButton(name).disabled).toBe(false);
    await addItem(name);
    await finishServerWrites(server);
    expect(server.value).toHaveLength(3);
    expect(status()?.textContent).toBe(SYNCED);
  });

  it('does not unlock controls when a stale StrictMode GET settles first', async () => {
    seed(key, item);
    const server = deferredServerFixture([item]);
    await render(<StrictMode><Component /></StrictMode>);
    expect(server.reads).toHaveLength(2);
    await settle(server.reads[0], true, server.reads[0].snapshot);
    await attemptPendingAdd(name);
    expect(status()?.textContent).toBe(LOADING);
    expect(server.writes).toHaveLength(0);
    await settle(server.reads[1], false);
    expect(createButton(name).disabled).toBe(false);
    await click(edit);
    expect(status()?.textContent).toBe(FAILED);
    expect(server.writes).toHaveLength(0);
    expect(server.value).toEqual([item]);
  });
});

describe('matrix failed-read seed regression', () => {
  it('keeps failed empty cache free of fabricated projects through edit and healthy remount', async () => {
    const [, , key, item] = cases[1];
    const remote = [{ ...item, id: 'real-cloud', title: 'Real cloud project' }];
    const server = serverFixture(remote, () => ({ ok: false, status: 503 }));
    await render(<ProjectPriorityMatrix />);
    expect.soft(host.querySelectorAll('[aria-label^="归档 "]')).toHaveLength(0);
    expect(localStorage.getItem(key)).toBeNull();
    expect(status().textContent).toBe(FAILED);
    await addItem('matrix');
    const local = JSON.parse(localStorage.getItem(key));
    expect.soft(local).toHaveLength(1);
    expect.soft(local.map(entry => entry.title)).toEqual(['Offline addition']);
    expect(methods(server)).toEqual(['GET']);
    expect(server.value).toEqual(remote);
    expect(status().textContent).toBe(FAILED);
    await act(async () => root.unmount());
    root = createRoot(host);
    server.readable = true;
    await render(<ProjectPriorityMatrix />);
    expect(status().textContent).toBe(SYNCED);
    expect.soft(server.value).toHaveLength(2);
    expect.soft(server.value.map(entry => entry.title).sort()).toEqual(['Offline addition', 'Real cloud project']);
    expect(server.value.find(entry => entry.id === 'real-cloud')).toEqual(remote[0]);
    expect(JSON.parse(localStorage.getItem(key))).toEqual(server.value);
    expect(localStorage.getItem(key + ':cloudmerged')).toBe('true');
    expect(methods(server)).toEqual(['GET', 'GET', 'PUT', 'PUT']);
  });

  it.each([null, []])('retains default seeding for usable empty GET %j', async value => {
    const server = serverFixture([], () => ({ ok: true, json: async () => ({ value }) }));
    await render(<ProjectPriorityMatrix />);
    expect(host.querySelectorAll('[aria-label^="归档 "]').length).toBeGreaterThan(0);
    expect(server.value.length).toBeGreaterThan(0);
    expect(status().textContent).toBe(SYNCED);
    expect(methods(server)).toEqual(['GET', 'PUT']);
  });
});

for (const [name, Component, key, item, edit] of cases) describe(name + ' network deadlines', () => {
  it('unlocks local edits at 15 seconds and fences late GET success from cache, permission and status', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    seed(key, item);
    const remote = [{ ...item, id: 'remote-only', name: 'Unseen milestone', title: 'Unseen project' }];
    const server = deferredServerFixture(remote);
    const raw = localStorage.getItem(key);
    await render(<Component />);
    await attemptPendingAdd(name);
    await act(async () => vi.advanceTimersByTimeAsync(14999));
    expect(status().textContent).toBe(LOADING);
    expect(createButton(name).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(status().textContent).toBe(FAILED);
    expect(createButton(name).disabled).toBe(false);
    expect(server.reads[0].options.signal.aborted).toBe(true);
    expect(localStorage.getItem(key)).toBe(raw);
    await addItem(name);
    await click(edit);
    const edited = localStorage.getItem(key);
    expect(JSON.parse(edited)).toHaveLength(2);
    expect(status().textContent).toBe(FAILED);
    expect(server.writes).toHaveLength(0);
    await settle(server.reads[0], true, server.reads[0].snapshot);
    expect(localStorage.getItem(key)).toBe(edited);
    expect(status().textContent).toBe(FAILED);
    expect(host.textContent).not.toContain(item.name ? 'Unseen milestone' : 'Unseen project');
    await addItem(name);
    expect(server.writes).toHaveLength(0);
    expect(server.value).toEqual(remote);
    // Allow the existing matrix add-notice timer to clear too.\n    await act(async () => vi.advanceTimersByTimeAsync(2200));\n    expect(status().textContent).toBe(FAILED);\n    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases the full union after consolidation timeout without acknowledging a late PUT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    localStorage.setItem(key, JSON.stringify([item]));
    const remote = [{ ...item, id: 'remote-only', name: 'Cloud milestone', title: 'Cloud project' }];
    const server = deferredServerFixture(remote);
    await render(<Component />);
    await settle(server.reads[0], true, server.reads[0].snapshot);
    await attemptPendingAdd(name);
    await act(async () => vi.advanceTimersByTimeAsync(14999));
    expect(status().textContent).toBe(LOADING);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(createButton(name).disabled).toBe(false);
    expect(server.writes[0].options.signal.aborted).toBe(true);
    expect(host.textContent).toContain(item.name || item.title);
    expect(host.textContent).toContain(item.name ? 'Cloud milestone' : 'Cloud project');
    expect(localStorage.getItem(key + ':cloudmerged')).toBeNull();
    // Matrix's existing hydration PUT is a separate permitted operation.
    if (name === 'matrix') {
      expect(server.writes).toHaveLength(2);
      expect(JSON.parse(server.writes[1].options.body).value).toHaveLength(2);
      await settle(server.writes[1], false);
    } else {
      expect(server.writes).toHaveLength(1);
      expect(JSON.parse(localStorage.getItem(key))).toEqual([item]);
    }
    expect(status().textContent).toBe(FAILED);
    await addItem(name);
    const editWrite = server.writes.at(-1);
    expect(JSON.parse(editWrite.options.body).value).toHaveLength(3);
    await settle(editWrite, false);
    const edited = localStorage.getItem(key);
    // Server acceptance remains possible; its late result cannot change UI/cache/flag.
    await settle(server.writes[0], true);
    expect(localStorage.getItem(key)).toBe(edited);
    expect(localStorage.getItem(key + ':cloudmerged')).toBeNull();
    expect(status().textContent).toBe(FAILED);
    expect(host.textContent).toContain('Offline addition');
    // Allow the existing matrix add-notice timer to clear too.\n    await act(async () => vi.advanceTimersByTimeAsync(2200));\n    expect(status().textContent).toBe(FAILED);\n    expect(vi.getTimerCount()).toBe(0);
  });
});
