// Run against the generated popup and HTML, with only extension/network boundaries faked.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { createKnowledgeSavePayload } from './clipper-chrome/knowledge-contract.js';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const prefix = 'capture.pending.v1.';
const settings = { apiUrl: 'https://EXAMPLE.com:443/base/', apiToken: 'test-credential' };
const pending = state => Object.entries(state).filter(([key]) => key.startsWith(prefix));
const settle = async () => { for (let i = 0; i < 25; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
const ack = (status = 'saved', http = 200, extra = {}, overrides = {}) => {
  const response = new Response(http === 204 ? null : overrides.body ?? JSON.stringify({ ok: true, status, ...extra }), {
    status: http, headers: { 'content-type': overrides.contentType || 'application/json' },
  });
  Object.defineProperty(response, 'url', { value: overrides.url || 'https://example.com/base/api/knowledge-save' });
  Object.defineProperty(response, 'redirected', { value: overrides.redirected ?? false });
  return response;
};

export async function testRecovery(platform) {
  const base = platform === 'chrome' ? './clipper-chrome/' : './clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/';
  const html = await readFile(new URL(base + 'popup.html', import.meta.url), 'utf8');
  const script = (await readFile(new URL(base + 'popup.js', import.meta.url), 'utf8')).replace(/^import .*;$/m, '');
  const windows = [];
  async function open(state, options = {}) {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://extension.test/popup.html' });
    windows.push(dom.window);
    const w = dom.window;
    const calls = [];
    const runtime = {};
    const storageListeners = [];
    let injected = false;
    // Chrome callback API reports failures through runtime.lastError; Safari browser API rejects.
    const invoke = fn => (...args) => {
      const cb = typeof args.at(-1) === 'function' ? args.pop() : null;
      const run = async () => structuredClone(await fn(...args));
      if (!cb) return run();
      run().then(cb, err => { runtime.lastError = { message: err.message }; cb(); delete runtime.lastError; });
    };
    const api = {
      runtime,
      storage: { local: {
        get: invoke(keys => { if (options.readError) throw new Error('storage unavailable'); return keys === null ? state : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in state).map(k => [k, state[k]])); }),
        set: invoke(values => { if (options.quota) throw new Error('QUOTA_BYTES exceeded'); if (!options.dropWrite) Object.assign(state, structuredClone(values)); }),
        remove: invoke(key => { if (options.removeError) throw new Error('remove failed'); delete state[key]; }),
      }, onChanged: { addListener(fn) { storageListeners.push(fn); } } },
      tabs: {
        query: invoke(() => { if (options.tabError) throw new Error('tab unavailable'); return options.noTab ? [] : [{ id: 1, url: options.url || 'https://article.test/one', title: 'Article' }]; }),
        sendMessage: invoke(() => { if (options.extractionError) throw new Error('blocked'); if (options.fallbackExtraction && !injected) return undefined; return { ok: true, title: 'Article', content: options.content || 'Captured body' }; }),
      },
      scripting: { executeScript: invoke(() => { if (options.fallbackExtraction) { injected = true; return []; } throw new Error('blocked'); }) },
    };
    w[platform === 'safari' && !options.callbackSafari ? 'browser' : 'chrome'] = api;
    Object.defineProperty(w, 'crypto', { value: options.noRandomUUID ? { subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) } : webcrypto });
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
    w.createKnowledgeSavePayload = createKnowledgeSavePayload;
    w.fetch = async (url, init) => {
      calls.push({ url, init });
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, 'Bearer ' + state.apiToken.trim());
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.ok(pending(state).some(([, r]) => JSON.stringify(r.payload) === init.body), 'payload must be persisted before fetch');
      return options.fetch ? options.fetch(url, init) : ack();
    };
    w.eval(script);
    await settle();
    return {
      calls, options, close: () => w.close(),
      storageChanged: async () => { storageListeners.forEach(fn => fn({}, "local")); await settle(); },
      click: async id => { w.document.getElementById(id).click(); await settle(); },
      retry: async () => { const button = w.document.querySelector('#pending-list button'); assert.ok(button, 'recoverable record has a retry button'); button.click(); await settle(); },
      text: id => w.document.getElementById(id)?.textContent || '',
      button: () => w.document.querySelector('#pending-list button'),
      w,
    };
  }
  try {
    const state = { ...settings };
    const first = await open(state, { fetch: async () => { throw new Error('offline'); } });
    await first.click('save-btn');
    assert.equal(pending(state).length, 1, 'failed send persists capture');
    const [key, record] = pending(state)[0];
    assert.equal(record.destination, 'https://example.com/base');
    assert.equal(record.credentialFingerprint, Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(settings.apiToken))).toString('hex'));
    assert.equal(JSON.stringify(record).includes(settings.apiToken), false);
    assert.equal(record.payload.channel, platform + '_clipper');
    first.close();
    const restored = await open(state, { tabError: true });
    assert.equal(restored.calls.length, 0, 'opening must never resend');
    assert.match(restored.text('pending-list'), /Article/);
    await restored.retry();
    assert.equal(restored.calls.length, 1);
    assert.equal(restored.calls[0].init.body, first.calls[0].init.body, 'restart retry sends byte-identical payload');
    assert.equal(restored.calls[0].url, 'https://example.com/base/api/knowledge-save');
    assert.deepEqual(JSON.parse(restored.calls[0].init.body), { type: 'url', content: 'https://article.test/one', channel: platform + '_clipper', extracted: { title: 'Article', content: 'Captured body' } });
    assert.equal(pending(state).length, 0);

    for (const options of [{ dropWrite: true }, { content: 'x'.repeat(2 * 1024 * 1024) }]) {
      const state = { ...settings };
      const popup = await open(state, options);
      await popup.click('save-btn');
      assert.equal(popup.calls.length, 0, 'unverified or oversized record must not send');
      assert.equal(pending(state).length, 0);
      assert.match(popup.text('status'), /未发送/);
    }
    const fullState = { ...settings };
    for (let i = 0; i < 100; i++) fullState[prefix + i] = structuredClone(record);
    const full = await open(fullState);
    await full.click('save-btn');
    assert.equal(full.calls.length, 0);
    assert.equal(pending(fullState).length, 100, 'full queue must never evict');
    assert.match(full.text('status'), /100/);
    for (const apiUrl of ['http://remote.test', 'http://localhost.evil.test', 'http://127.0.0.2', 'https://user:password@example.com', 'https://example.com/?query=1', 'https://example.com/#fragment']) {
      const state = { apiUrl, apiToken: settings.apiToken };
      const popup = await open(state);
      await popup.click('save-btn');
      assert.equal(popup.calls.length, 0);
      assert.equal(pending(state).length, 0);
      assert.match(popup.text('status'), /HTTPS/);
    }

    for (const callbackSafari of [false, true]) {
      const state = { ...settings };
      const popup = await open(state, { quota: true, callbackSafari });
      await popup.click('save-btn');
      assert.equal(popup.calls.length, 0, 'quota must prevent network');
      assert.match(popup.text('status'), /QUOTA|存储/);
    }

    for (const changed of [{ apiToken: 'different-account' }, { apiUrl: 'https://other.test' }, { apiToken: '' }]) {
      const state = { ...settings, ...changed, [key]: structuredClone(record) };
      const popup = await open(state, { extractionError: true });
      assert.match(popup.text('pending-list'), /Article/);
      assert.equal(popup.button().disabled, true);
      await popup.retry();
      assert.equal(popup.calls.length, 0);
      assert.equal(pending(state).length, 1);
    }
    // Recheck settings on click, even if a different popup changed them after render.
    const changedState = { ...settings, [key]: structuredClone(record) };
    const changed = await open(changedState);
    changedState.apiToken = 'new-account';
    await changed.retry();
    assert.equal(changed.calls.length, 0);

    for (const response of [ack('saved', 200, {}, { body: '{' }), ack('saved', 204), ack('saved', 200, {}, { body: new Uint8Array([255]) }), ack('saved', 302), ack('saved', 307), ack('saved', 200, {}, { redirected: true }), ack('saved', 200, {}, { url: 'https://evil.test/api/knowledge-save' }), ack('saved', 200, {}, { contentType: 'text/html' }), ack('saved', 200, {}, { body: 'x'.repeat(65537) }), ack('saved', 500), ack('saved', 401), ack('saved', 429), ack('future'), ack('saved', 200, { error: 'failure' }), ack(undefined, 200, { status: undefined }), ack('saved', 200, { ok: 'true' }), ack('saved', 200, { ok: false }), ack('saved', 200, {}, { body: 'null' })]) {
      const state = { ...settings, [key]: structuredClone(record) };
      const popup = await open(state, { noTab: true, fetch: async () => response });
      await popup.retry();
      assert.equal(pending(state).length, 1, 'invalid acknowledgement must retain record');
      assert.match(popup.text('status'), /保留|待恢复/);
    }
    for (const status of ['saved', 'queued', 'duplicate']) {
      const state = { ...settings, [key]: structuredClone(record) };
      const popup = await open(state, { fetch: async () => ack(status) });
      await popup.retry();
      assert.equal(pending(state).length, 0, status + ' acknowledgement removes record');
      assert.ok(popup.text('status').includes({ saved: '已保存', queued: '已进入云端队列', duplicate: '已保存过' }[status]));
    }

    for (const apiUrl of ['http://localhost:3000', 'http://127.0.0.1', 'http://[::1]']) {
      const state = { apiUrl, apiToken: settings.apiToken };
      const popup = await open(state, { fetch: async url => ack('saved', 200, {}, { url }) });
      await popup.click('save-btn');
      assert.equal(popup.calls.length, 1);
      assert.equal(pending(state).length, 0);
    }
    for (const options of [{ noRandomUUID: true }, { fallbackExtraction: true }]) {
      const state = { ...settings };
      const popup = await open(state, options);
      await popup.click('save-btn');
      assert.equal(popup.calls.length, 1, 'older WebKit ID and extraction fallback must work');
      assert.equal(pending(state).length, 0);
    }
    const changedRows = { ...settings };
    const notified = await open(changedRows, { noTab: true });
    changedRows[key] = structuredClone(record);
    await notified.storageChanged();
    assert.match(notified.text('pending-list'), /Article/);
    assert.equal(notified.calls.length, 0);

    // Real settings controls restore the original binding without automatically sending.
    const configuredState = { ...settings, apiToken: 'changed', [key]: structuredClone(record) };
    const configured = await open(configuredState, { noTab: true });
    configured.w.document.querySelector('details').open = true;
    configured.w.document.getElementById('api-url').value = 'https://example.com/base///';
    configured.w.document.getElementById('api-token').value = settings.apiToken;
    await configured.click('save-settings');
    assert.equal(configured.button().disabled, false, 'equivalent normalized destination permits manual retry');
    await configured.storageChanged();
    assert.equal(configured.calls.length, 0, 'settings/storage events must never send');
    await configured.retry();
    assert.equal(pending(configuredState).length, 0);

    const readState = { ...settings, [key]: structuredClone(record) };
    const readFailure = await open(readState, { readError: true });
    assert.match(readFailure.text('pending-info'), /无法读取/);
    await readFailure.click('save-btn');
    assert.equal(readFailure.calls.length, 0);
    assert.equal(pending(readState).length, 1);

    // Callback Safari fallback also completes a successful write/send/remove cycle.
    const fallbackState = { ...settings };
    const fallback = await open(fallbackState, { callbackSafari: true });
    await fallback.click('save-btn');
    assert.equal(fallback.calls.length, 1);
    assert.equal(pending(fallbackState).length, 0);

    // Defensive guard if some external writer replaces an in-flight record.
    const replacedState = { ...settings, [key]: structuredClone(record) };
    let finishReplacement;
    const replaced = await open(replacedState, { fetch: () => new Promise(resolve => { finishReplacement = resolve; }) });
    await replaced.retry();
    replacedState[key].payload.extracted.content = 'Newer payload';
    finishReplacement(ack()); await settle();
    assert.equal(replacedState[key].payload.extracted.content, 'Newer payload');

    const repeatedState = { ...settings };
    const repeated = await open(repeatedState, { fetch: async () => { throw new Error('offline'); } });
    await repeated.click('save-btn');
    const [originalKey, originalRecord] = structuredClone(pending(repeatedState)[0]);
    await repeated.click('save-btn');
    assert.equal(pending(repeatedState).length, 2, 'new capture of same page must get a new key');
    assert.deepEqual(repeatedState[originalKey], originalRecord);

    // Two popup contexts capture concurrently: no read/modify/write shared array.
    const concurrent = { ...settings };
    const a = await open(concurrent, { fetch: async () => { throw new Error('offline'); } });
    const b = await open(concurrent, { url: 'https://article.test/two', fetch: async () => { throw new Error('offline'); } });
    await Promise.all([a.click('save-btn'), b.click('save-btn')]);
    assert.equal(pending(concurrent).length, 2);
    assert.equal(new Set(pending(concurrent).map(([, r]) => r.payload.content)).size, 2);
    const before = structuredClone(concurrent);
    let resolveA, resolveB;
    const r1 = await open(concurrent, { fetch: () => new Promise(resolve => { resolveA = resolve; }) });
    const r2 = await open(concurrent, { fetch: () => new Promise(resolve => { resolveB = resolve; }) });
    await Promise.all([r1.retry(), r2.retry()]);
    const newer = await open(concurrent, { url: 'https://article.test/new', fetch: async () => { throw new Error('offline'); } });
    await newer.click('save-btn');
    resolveA(ack()); resolveB(ack()); await settle();
    assert.equal(pending(concurrent).length, 2, 'two retries only remove their original item');
    assert.ok(pending(concurrent).some(([, r]) => r.payload.content.endsWith('/new')));
    assert.ok(pending(concurrent).some(([k, r]) => before[k] && JSON.stringify(r) === JSON.stringify(before[k])));

    // Server accepted but popup died before reading acknowledgement: reopen offers manual retry.
    const interruptedState = { ...settings };
    const interrupted = await open(interruptedState, { fetch: () => new Promise(() => {}) });
    await interrupted.click('save-btn');
    assert.match(interrupted.text('pending-list'), /Article/, 'in-flight capture is visible');
    interrupted.close();
    const reopened = await open(interruptedState, { noTab: true, fetch: async () => ack('duplicate') });
    assert.equal(reopened.calls.length, 0);
    await reopened.retry();
    assert.equal(pending(interruptedState).length, 0);

    const removeState = { ...settings, [key]: structuredClone(record) };
    const removeFailure = await open(removeState, { removeError: true });
    await removeFailure.retry();
    assert.equal(pending(removeState).length, 1);
    assert.match(removeFailure.text('status'), /保留|待恢复/);
    console.log(platform + ' generated popup recovery behavior ok');
  } finally { windows.forEach(w => w.close()); }
}
