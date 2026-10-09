// @vitest-environment jsdom
// __tests__/clip-page-session.test.jsx — P0-c §3.3: /clip calls /api/knowledge-save with the browser
// session (same-origin cookies), never an embedded bearer; a 401 points to login.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ClipPage from '../app/clip/page.js';

const setValue = (input, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); };
let root, host;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = null; vi.unstubAllGlobals(); });
async function mount() {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<ClipPage />));
}
const reply = (status, body) => ({ status, ok: status < 300, json: async () => body });

describe('/clip', () => {
  it('embeds no token and sends the session, not a bearer', async () => {
    const source = readFileSync(resolve(process.cwd(), 'app/clip/page.js'), 'utf8');
    expect(source).not.toContain('NEXT_PUBLIC_INBOX_TOKEN'); expect(source).not.toMatch(/Authorization/);
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { ok: true, status: 'saved', title: 'T', folder: '00-inbox', tags: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    const input = host.querySelector('input[type=url]');
    await act(async () => setValue(input, 'https://example.org/a'));
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/knowledge-save'); expect(options.credentials).toBe('same-origin');
    expect(options.headers.Authorization).toBeUndefined();
    expect(JSON.parse(options.body)).toEqual({ type: 'url', content: 'https://example.org/a', channel: 'mobile_clip' });
    expect(host.textContent).toContain('已保存');
  });
  it('a 401 tells the visitor to sign in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(401, { error: 'Unauthorized' })));
    await mount();
    const input = host.querySelector('input[type=url]');
    await act(async () => setValue(input, 'https://example.org/a'));
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(host.textContent).toContain('请先登录');
    expect(host.querySelector('a[href="/login?next=/clip"]')).not.toBeNull();
  });
});
