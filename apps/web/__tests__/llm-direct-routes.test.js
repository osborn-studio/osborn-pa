import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));
import { POST as portal } from '../app/api/portal-translate/route.js';
import { POST as reschedule } from '../app/api/reschedule/route.js';
import { POST as voice } from '../app/api/voice-command/route.js';

const envelope = content => () => Response.json({ model: 'gpt-4o-mini', choices: [{ finish_reason: 'stop', message: { content } }] });
const upstream = status => () => new Response('SECRET upstream body', { status });
const seq = (...fns) => { const f = vi.fn(); for (const x of fns) f.mockImplementationOnce(async () => x()); return f; };
const req = (path, body) => new Request(`http://localhost:3000/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer integ-tok' }, body: JSON.stringify(body) });
const body = call => JSON.parse(fetch.mock.calls[call][1].body);
beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('INTEGRATION_TOKEN', 'integ-tok'); vi.stubEnv('OPENAI_API_KEY', 'sk');
  vi.stubEnv('DASHSCOPE_TEXT_API_KEY', ''); vi.stubEnv('DASHSCOPE_API_KEY', ''); vi.stubEnv('GEMINI_API_KEY', '');
});
afterEach(() => vi.unstubAllGlobals());

describe('portal-translate via the unified client', () => {
  it('sends the seed request to OpenAI', async () => {
    vi.stubGlobal('fetch', seq(envelope('你好')));
    const res = await portal(req('portal-translate', { text: 'hello', from: 'en', to: 'zh' }));
    expect(await res.json()).toEqual({ translated: '你好' });
    expect(fetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    const b = body(0);
    expect(b).toMatchObject({ model: 'gpt-4o-mini', max_tokens: 4096 }); expect(b.temperature).toBeUndefined();
  });
  it('returns 502 without upstream text, and 503 without a key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => upstream(500)()));
    const res = await portal(req('portal-translate', { text: 'hello', from: 'en', to: 'zh' }));
    expect(res.status).toBe(502); expect(await res.text()).not.toContain('SECRET');
    vi.stubEnv('OPENAI_API_KEY', '');
    expect((await portal(req('portal-translate', { text: 'hello', from: 'en', to: 'zh' }))).status).toBe(503);
  });
});
describe('reschedule via the unified client', () => {
  const input = { transcript: '改到下午三点', currentDate: '2026-09-29', currentTimeStart: '10:00', currentTitle: '会', today: '2026-09-29' };
  it('sends the seed request and parses JSON', async () => {
    vi.stubGlobal('fetch', seq(envelope('{"date":"2026-09-29","timeStart":"15:00","timeEnd":"null","title":null}')));
    const res = await reschedule(req('reschedule', input));
    expect(await res.json()).toEqual({ date: '2026-09-29', timeStart: '15:00', timeEnd: null, title: null });
    expect(body(0)).toMatchObject({ model: 'gpt-4o-mini', max_tokens: 120, temperature: 0 });
    expect(body(0).response_format).toBeUndefined();
  });
  it('non-JSON output is 502 without echoing the model output; no key is 503', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => envelope('SECRET not json')()));
    const res = await reschedule(req('reschedule', input));
    expect(res.status).toBe(502); expect(await res.text()).not.toContain('SECRET');
    vi.stubEnv('OPENAI_API_KEY', '');
    expect((await reschedule(req('reschedule', input))).status).toBe(503);
  });
});
describe('voice-command via the unified client', () => {
  it('sends response_format and no temperature', async () => {
    vi.stubGlobal('fetch', seq(envelope('{"action":"unknown","params":{},"response":"好"}')));
    await voice(req('voice-command', { transcript: '你好' }));
    expect(body(0)).toMatchObject({ model: 'gpt-4o-mini', max_tokens: 500, response_format: { type: 'json_object' } });
    expect(body(0).temperature).toBeUndefined();
  });
  it('keeps the friendly unknown response when the model output is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => envelope('not json')()));
    const res = await voice(req('voice-command', { transcript: '你好' }));
    expect((await res.json()).response).toContain('抱歉，我没能理解您的指令');
  });
  it('returns 502 without upstream text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => upstream(500)()));
    const res = await voice(req('voice-command', { transcript: '你好' }));
    expect(res.status).toBe(502); expect(await res.text()).not.toContain('SECRET');
  });
});
