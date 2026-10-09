// Spend admission inside the shared clients (second-user design §3.5, I8): one reservation per
// provider attempt under one request id, settle at actual usage, release only on definite 4xx
// refusals, keep on unknown outcomes, refuse without a tenant or a safe bound, and SPEND_LIMIT is
// final (never a fallback to the next provider). The database contract is proven by
// scripts/test-user-spend-db.mjs and scripts/test-llm-spend-wiring-db.mjs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveTask, complete } from '../app/api/lib/llm/client.js';
import { __setUsageSinkForTests } from '../app/api/lib/llm/usage.js';
import { __setSpendGateForTests, rpcSpendGate, inputTokenUpperBound, attemptUpperBound, isSpendRefusal, spendRefusal } from '../app/api/lib/llm/admission.js';
import { embedText, embedBatch, EMBEDDING_DIM, EMBEDDING_PRICE } from '../app/api/lib/knowledge/embed.js';
import { recordingSpendGate, unlimitedSpendGate } from './setup/spend-double.js';

const USER = '11111111-1111-4111-8111-111111111111';
const ok = (content, o = {}) => () => Response.json({ model: o.model ?? 'gpt-4o-mini', choices: [{ finish_reason: o.finish ?? 'stop', message: { content } }], usage: { prompt_tokens: o.input ?? 100, completion_tokens: o.output ?? 20 } });
const status = s => () => new Response('secret upstream text', { status: s });
const seq = (...fns) => { const f = vi.fn(); for (const x of fns) f.mockImplementationOnce(async (...a) => x(...a)); return f; };
// Seed prices are null: a priced snapshot stands in for the owner's configured prices.
const PRICE = { version: 1, input: 1_000_000, output: 4_000_000 };   // 1 CNY / 4 CNY per million tokens
async function priced(task) {
  const base = await resolveTask(task);
  return Object.freeze({ ...base, attempts: base.attempts.map(a => ({ ...a, price: PRICE })) });
}
let rows, queued, gate;
const drain = async () => { while (queued.length) await queued.shift()(); };
beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('OPENAI_API_KEY', 'sk'); vi.stubEnv('DASHSCOPE_TEXT_API_KEY', 'ds'); vi.stubEnv('DASHSCOPE_API_KEY', 'ds-us'); vi.stubEnv('GEMINI_API_KEY', '');
  rows = []; queued = []; __setUsageSinkForTests(async r => { rows.push(...r); }, fn => queued.push(fn));
  gate = recordingSpendGate(); __setSpendGateForTests(gate);
});
afterEach(() => { vi.unstubAllGlobals(); __setUsageSinkForTests(async () => {}, () => {}); __setSpendGateForTests(unlimitedSpendGate()); });

describe('bounds', () => {
  it('bounds prompt tokens by UTF-8 bytes plus framing, and refuses unknown content shapes', () => {
    expect(inputTokenUpperBound([{ role: 'user', content: 'abcd' }])).toBe(8 + 4 + 8);
    expect(inputTokenUpperBound([{ role: 'system', content: '事实' }, { role: 'user', content: 'x' }])).toBe(8 + 6 + 8 + 1 + 8);
    expect(inputTokenUpperBound([{ role: 'user', content: [{ type: 'text', text: 'ab' }] }])).toBe(8 + 2 + 8);
    // Anything that cannot be priced by bytes (images, audio, unknown parts) has no bound at all.
    expect(inputTokenUpperBound([{ role: 'user', content: [{ type: 'text', text: 'ab' }, { type: 'image_url', image_url: { url: 'data:...' } }] }])).toBeNull();
    expect(inputTokenUpperBound([{ role: 'user', content: [{ type: 'input_audio', input_audio: {} }] }])).toBeNull();
    expect(inputTokenUpperBound([{ role: 'user', content: [{ text: 'no type' }] }])).toBeNull();
    expect(inputTokenUpperBound([{ role: 'user', content: 42 }])).toBeNull();
    expect(inputTokenUpperBound([{ role: 'user' }])).toBeNull();
    expect(inputTokenUpperBound(null)).toBeNull();
  });
  it('attempt bound = input × price_in + max_tokens × price_out, null without a price or cap', async () => {
    const a = { ...(await priced('classify')).attempts[0] };
    const msgs = [{ role: 'user', content: 'abcd' }];
    expect(attemptUpperBound(a, msgs)).toBe(Math.ceil((20 * PRICE.input + 300 * PRICE.output) / 1_000_000));
    expect(attemptUpperBound({ ...a, price: { ...PRICE, output: null } }, msgs)).toBeNull();
    expect(attemptUpperBound({ ...a, params: { ...a.params, max_tokens: null } }, msgs)).toBeNull();
    expect(attemptUpperBound((await resolveTask('classify')).attempts[0], msgs)).toBeNull();   // seed: unpriced
  });
  it('spend refusals carry stable codes, statuses and never fall back', () => {
    for (const [code, st] of [['SPEND_LIMIT', 429], ['SPEND_LIMIT_MISSING', 403], ['SPEND_BOUND_UNAVAILABLE', 503], ['SPEND_UNAVAILABLE', 503]]) {
      const e = spendRefusal(code);
      expect([e.code, e.status, e.cls, e.spend, isSpendRefusal(e)]).toEqual([code, st, 'config', true, true]);
    }
    expect(isSpendRefusal(new Error('LLM_ALL_FAILED'))).toBe(false);
  });
});

describe('complete — reservation per provider attempt', () => {
  it('reserves the upper bound before the call under one request id and settles at actual usage', async () => {
    const s = await priced('classify');
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}', { input: 100, output: 20 })()));
    const r = await complete({ snapshot: s, userId: USER, messages: [{ role: 'user', content: 'abcd' }] });
    expect(r.json).toEqual({ a: 1 });
    expect(gate.calls.map(c => c[0])).toEqual(['reserve', 'settle']);
    const [, args] = gate.calls[0];
    expect(args).toMatchObject({ userId: USER, meter: 'llm_text', attemptNo: 1, bound: Math.ceil((20 * PRICE.input + 300 * PRICE.output) / 1_000_000) });
    expect(args.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(gate.calls[1]).toEqual(['settle', 'res-1', Math.round((100 * PRICE.input + 20 * PRICE.output) / 1_000_000)]);
    await drain();
    expect(rows.map(x => x.user_id)).toEqual([USER]);
  });
  it('numbers attempts across a cross-provider fallback under the same request id', async () => {
    const s = await priced('classify');
    vi.stubGlobal('fetch', seq(status(503), ok('{"a":1}')));
    await complete({ snapshot: s, userId: USER, messages: [{ role: 'user', content: 'x' }] });
    const reserves = gate.calls.filter(c => c[0] === 'reserve').map(c => c[1]);
    expect(reserves.map(a => a.attemptNo)).toEqual([1, 2]);
    expect(new Set(reserves.map(a => a.requestId)).size).toBe(1);
    // 5xx may have been billed: attempt 1 keeps its reservation; attempt 2 settles.
    expect(gate.calls.filter(c => c[0] !== 'reserve')).toEqual([['settle', 'res-2', expect.any(Number)]]);
  });
  it.each([
    ['401', status(401), 'release'],
    ['403', status(403), 'release'],
    ['400', status(400), 'release'],
    ['429', status(429), 'keep'],
    ['5xx', status(503), 'keep'],
    ['network', () => { throw new TypeError('fetch failed'); }, 'keep'],
  ])('%s → %s the reservation', async (_, first, outcome) => {
    const s = await priced('classify');
    vi.stubGlobal('fetch', seq(first, ok('{"a":1}')));
    await complete({ snapshot: s, userId: USER, messages: [] });
    const afterFirst = gate.calls.filter(c => c[0] !== 'reserve' && c[1] === 'res-1');
    expect(afterFirst).toEqual(outcome === 'release' ? [['release', 'res-1']] : []);
  });
  it('timeout keeps the reservation', async () => {
    const base = await priced('polish');
    const s = Object.freeze({ ...base, deadline_ms: 5000, attempts: base.attempts.map(a => ({ ...a, attempt_timeout_ms: 1000 })) });
    vi.stubGlobal('fetch', seq((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('t', 'TimeoutError')))), ok('late')));
    expect((await complete({ snapshot: s, userId: USER, messages: [] })).text).toBe('late');
    expect(gate.calls.filter(c => c[0] !== 'reserve')).toEqual([['settle', 'res-2', expect.any(Number)]]);
  });
  it('a missing provider key releases (nothing was sent)', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk');
    const base = await priced('classify');
    vi.stubEnv('OPENAI_API_KEY', '');   // key disappears after the snapshot was taken
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    await complete({ snapshot: base, userId: USER, messages: [] });
    expect(gate.calls.filter(c => c[1] === 'res-1' && c[0] !== 'reserve')).toEqual([['release', 'res-1']]);
  });
  it('a billed refusal or unusable output with a usage report settles at the reported usage', async () => {
    const s = await priced('title');
    vi.stubGlobal('fetch', vi.fn(async () => ok('I cannot help with that', { input: 50, output: 5 })()));
    await expect(complete({ snapshot: s, userId: USER, messages: [] })).rejects.toMatchObject({ cls: 'refused' });
    expect(gate.calls[1]).toEqual(['settle', 'res-1', Math.round((50 * PRICE.input + 5 * PRICE.output) / 1_000_000)]);
    gate = recordingSpendGate(); __setSpendGateForTests(gate);
    vi.stubGlobal('fetch', seq(ok('x', { finish: 'length', input: 10, output: 300 }), ok('{"a":1}')));
    await complete({ snapshot: await priced('classify'), userId: USER, messages: [] });
    expect(gate.calls.filter(c => c[0] === 'settle').map(c => c[1])).toEqual(['res-1', 'res-2']);
  });
  it('streams keep the reservation (no usage report) and still carry the tenant on the usage row', async () => {
    const s = await priced('translate');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('data: [DONE]\n\n', { status: 200 })));
    const r = await complete({ snapshot: s, userId: USER, messages: [] });
    r.finish(true);
    expect(gate.calls.map(c => c[0])).toEqual(['reserve']);
    await drain(); expect(rows[0].user_id).toBe(USER);
  });
  it('SPEND_LIMIT is final: no provider call, no usage row, no fallback', async () => {
    gate = recordingSpendGate({ refuse: async () => { throw spendRefusal('SPEND_LIMIT', { remaining: 0 }); } }); __setSpendGateForTests(gate);
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT', status: 429, cls: 'config', remaining: 0 });
    expect(fetch).not.toHaveBeenCalled();
    await drain(); expect(rows).toEqual([]);
  });
  it('SPEND_LIMIT on the second attempt ends the call instead of trying the next provider, flagged paid', async () => {
    let n = 0;
    gate = recordingSpendGate({ refuse: async () => { if (++n === 2) throw spendRefusal('SPEND_LIMIT'); } }); __setSpendGateForTests(gate);
    vi.stubGlobal('fetch', seq(status(503), ok('{"a":1}')));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT', paid: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    // A refusal before any provider attempt is not paid.
    gate = recordingSpendGate({ refuse: async () => { throw spendRefusal('SPEND_LIMIT'); } }); __setSpendGateForTests(gate);
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT', paid: false });
    // Nor is one after an attempt whose reservation was released (4xx: nothing billed).
    n = 0; gate = recordingSpendGate({ refuse: async () => { if (++n === 2) throw spendRefusal('SPEND_LIMIT'); } }); __setSpendGateForTests(gate);
    vi.stubGlobal('fetch', seq(status(401), ok('{"a":1}')));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT', paid: false });
    expect(gate.calls.filter(c => c[0] === 'release')).toEqual([['release', 'res-1']]);
  });
});

describe('complete — accounting is bounded by the request', () => {
  const hanging = () => ({ reserve: () => new Promise(() => {}), settle: async () => {}, release: async () => {} });
  it('a stalled reservation fails closed within the deadline (SPEND_UNAVAILABLE), no provider call', async () => {
    __setSpendGateForTests(hanging());
    const base = await priced('classify');
    const s = Object.freeze({ ...base, deadline_ms: 1200 });
    vi.stubGlobal('fetch', vi.fn());
    const t0 = Date.now();
    await expect(complete({ snapshot: s, userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_UNAVAILABLE', reason: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('an already-aborted caller never starts a reservation', async () => {
    const reserve = vi.fn(async () => { throw spendRefusal('SPEND_LIMIT'); });
    __setSpendGateForTests({ reserve, settle: async () => {}, release: async () => {} });
    const c = new AbortController(); c.abort();
    vi.stubGlobal('fetch', vi.fn());
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [], signal: c.signal })).rejects.toMatchObject({ code: 'LLM_ABORTED' });
    expect(reserve).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    // embed keeps its fail-safe contract on an aborted caller and starts nothing either.
    const usage = { rows: [], add(row) { this.rows.push(row); } };
    expect(await embedText('x', { apiKey: 'k', fetch, usage, signal: c.signal, userId: USER })).toBeNull();
    expect(usage.rows[0].error_class).toBe('aborted'); expect(reserve).not.toHaveBeenCalled();
  });
  it('a reservation that rejects after the caller aborted is handled, not an unhandled rejection', async () => {
    let rejectReserve;
    __setSpendGateForTests({ reserve: () => new Promise((_, reject) => { rejectReserve = reject; }), settle: async () => {}, release: async () => {} });
    const unhandled = vi.fn(); process.on('unhandledRejection', unhandled);
    const c = new AbortController();
    const p = complete({ snapshot: await priced('classify'), userId: USER, messages: [], signal: c.signal });
    setTimeout(() => { c.abort(); rejectReserve(spendRefusal('SPEND_LIMIT')); }, 20);
    await expect(p).rejects.toMatchObject({ code: 'LLM_ABORTED' });
    await new Promise(r => setTimeout(r, 30));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
  it('a caller abort during the reservation is LLM_ABORTED, no provider call', async () => {
    __setSpendGateForTests(hanging());
    const c = new AbortController();
    vi.stubGlobal('fetch', vi.fn());
    const p = complete({ snapshot: await priced('classify'), userId: USER, messages: [], signal: c.signal });
    setTimeout(() => c.abort(), 20);
    await expect(p).rejects.toMatchObject({ code: 'LLM_ABORTED', cls: 'aborted' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('a reservation that eats the deadline is released and nothing is sent', async () => {
    gate = recordingSpendGate({ refuse: () => new Promise(r => setTimeout(r, 400)) }); __setSpendGateForTests(gate);
    const base = await priced('classify');
    const s = Object.freeze({ ...base, deadline_ms: 1300 });
    vi.stubGlobal('fetch', vi.fn());
    await expect(complete({ snapshot: s, userId: USER, messages: [] })).rejects.toMatchObject({ code: 'LLM_ALL_FAILED' });
    expect(gate.calls.map(c => c[0])).toEqual(['reserve', 'release']);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('a settle that outlives the wait is handed to the request lifecycle (keep-alive), never dropped', async () => {
    const { admitAttempt, __setSpendKeepAliveForTests } = await import('../app/api/lib/llm/admission.js');
    const kept = []; __setSpendKeepAliveForTests(p => kept.push(p));
    try {
      let finish; const settle = vi.fn(() => new Promise(r => { finish = r; }));
      __setSpendGateForTests({ reserve: async () => ({ reservationId: 'r1', db: 'db' }), settle, release: async () => {} });
      const h = await admitAttempt({ userId: USER, meter: 'llm_text', bound: 1, requestId: USER, attemptNo: 1, settlementWaitMs: 20 });
      await h.settle(5);                        // returns after the wait, work still running
      expect(settle).toHaveBeenCalledWith('db', 'r1', 5);
      expect(kept).toHaveLength(1);
      finish(); await kept[0];
      // A settle that finishes within the wait is not handed over.
      __setSpendGateForTests({ reserve: async () => ({ reservationId: 'r2', db: 'db' }), settle: async () => {}, release: async () => {} });
      const h2 = await admitAttempt({ userId: USER, meter: 'llm_text', bound: 1, requestId: USER, attemptNo: 2, settlementWaitMs: 20 });
      await h2.settle(5);
      expect(kept).toHaveLength(1);
    } finally { __setSpendKeepAliveForTests(null); }
  });
  it('a slow settle does not hold the result hostage', async () => {
    gate = recordingSpendGate(); const slow = gate.settle; gate.settle = (...a) => new Promise(r => setTimeout(() => r(slow(...a)), 60)); __setSpendGateForTests(gate);
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    expect((await complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).json).toEqual({ a: 1 });
  });
});

describe('production gate policy (rpcSpendGate over a fake db)', () => {
  const rpcDb = (impl = async () => ({ data: { ok: true, reservation_id: '22222222-2222-4222-8222-222222222222', remaining: 5, state: 'reserved' } })) => ({ rpc: vi.fn(impl) });
  it('refuses without a tenant (SPEND_LIMIT_MISSING) before touching the database', async () => {
    const db = rpcDb(); __setSpendGateForTests(rpcSpendGate(async () => db));
    vi.stubGlobal('fetch', vi.fn());
    await expect(complete({ snapshot: await priced('classify'), messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT_MISSING', status: 403, reason: 'no_tenant' });
    await expect(complete({ snapshot: await priced('classify'), userId: 'owner', messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT_MISSING' });
    expect(db.rpc).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it('refuses when no safe upper bound exists (unpriced model) without calling the provider', async () => {
    const db = rpcDb(); __setSpendGateForTests(rpcSpendGate(async () => db));
    vi.stubGlobal('fetch', vi.fn());
    await expect(complete({ task: 'classify', userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_BOUND_UNAVAILABLE', status: 503 });
    expect(db.rpc).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it('maps the database answers: SPEND_LIMIT / SPEND_LIMIT_MISSING pass through, everything else fails closed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    __setSpendGateForTests(rpcSpendGate(async () => rpcDb(async () => ({ data: { ok: false, code: 'SPEND_LIMIT', remaining: 7 } }))));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT', remaining: 7 });
    __setSpendGateForTests(rpcSpendGate(async () => rpcDb(async () => ({ data: { ok: false, code: 'SPEND_LIMIT_MISSING' } }))));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_LIMIT_MISSING' });
    __setSpendGateForTests(rpcSpendGate(async () => rpcDb(async () => ({ data: null, error: { message: 'down' } }))));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_UNAVAILABLE', status: 503 });
    __setSpendGateForTests(rpcSpendGate(async () => { throw new Error('no service client'); }));
    await expect(complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).rejects.toMatchObject({ code: 'SPEND_UNAVAILABLE' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reserves, then settles through the RPCs with the reservation id; settle failures never fail the call', async () => {
    const db = rpcDb(async name => name === 'spend_reserve'
      ? { data: { ok: true, reservation_id: '22222222-2222-4222-8222-222222222222', remaining: 5, state: 'reserved' } }
      : { data: null, error: { message: 'down' } });
    __setSpendGateForTests(rpcSpendGate(async () => db));
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await complete({ snapshot: await priced('classify'), userId: USER, messages: [] })).json).toEqual({ a: 1 });
    expect(db.rpc.mock.calls.map(c => c[0])).toEqual(['spend_reserve', 'spend_settle']);
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_user: USER, p_meter: 'llm_text', p_attempt_no: 1 });
    expect(db.rpc.mock.calls[1][1]).toMatchObject({ p_reservation: '22222222-2222-4222-8222-222222222222' });
    expect(err).toHaveBeenCalledWith('[llm.spend] settle failed');
    err.mockRestore();
  });
});

describe('embeddings — admission on the embedding meter', () => {
  const vec = () => Array.from({ length: EMBEDDING_DIM }, () => 0.01);
  const response = (data, usage = { prompt_tokens: 12 }) => vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data, model: 'text-embedding-3-small', usage }) });
  const recorder = () => { const r = []; return { rows: r, add: row => r.push(row) }; };
  it('reserves input bytes × price before the request and settles at the reported tokens (embedText and embedBatch)', async () => {
    const usage = recorder();
    expect(await embedText('事实 fact', { apiKey: 'k', fetch: response([{ index: 0, embedding: vec() }]), usage, userId: USER })).toEqual(vec());
    const bytes = 8 + Buffer.byteLength('事实 fact') + 8;
    expect(gate.calls[0][1]).toMatchObject({ userId: USER, meter: 'embedding', attemptNo: 1, bound: Math.ceil(bytes * EMBEDDING_PRICE.input / 1_000_000) });
    expect(gate.calls[1]).toEqual(['settle', 'res-1', Math.round(12 * EMBEDDING_PRICE.input / 1_000_000)]);
    expect(usage.rows[0].user_id).toBe(USER);
    gate.calls.length = 0;
    await embedBatch(['a', 'bb'], { apiKey: 'k', fetch: response([{ index: 0, embedding: vec() }, { index: 1, embedding: vec() }]), usage: recorder(), userId: USER });
    expect(gate.calls[0][1]).toMatchObject({ meter: 'embedding', bound: Math.ceil((8 + 1 + 8 + 2 + 8) * EMBEDDING_PRICE.input / 1_000_000) });
    expect(gate.calls[1][0]).toBe('settle');
  });
  it('does not reserve without a key (nothing can be sent)', async () => {
    expect(await embedText('x', { apiKey: '', fetch: vi.fn(), usage: recorder(), userId: USER })).toBeNull();
    expect(gate.calls).toEqual([]);
  });
  it.each([[401, 'release'], [400, 'release'], [429, 'keep'], [503, 'keep']])('HTTP %i → %s', async (code, outcome) => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: code });
    expect(await embedText('x', { apiKey: 'k', fetch, usage: recorder(), userId: USER })).toBeNull();
    expect(gate.calls.filter(c => c[0] !== 'reserve')).toEqual(outcome === 'release' ? [['release', 'res-1']] : []);
  });
  it('network failures keep; malformed vectors settle at reported tokens (the provider billed them)', async () => {
    expect(await embedText('x', { apiKey: 'k', fetch: vi.fn().mockRejectedValue(new TypeError('x')), usage: recorder(), userId: USER })).toBeNull();
    expect(gate.calls.map(c => c[0])).toEqual(['reserve']);
    gate = recordingSpendGate(); __setSpendGateForTests(gate);
    expect(await embedText('x', { apiKey: 'k', fetch: response([{ index: 0, embedding: [1, 2] }], { prompt_tokens: 3 }), usage: recorder(), userId: USER })).toBeNull();
    expect(gate.calls[1]).toEqual(['settle', 'res-1', Math.round(3 * EMBEDDING_PRICE.input / 1_000_000)]);
  });
  it('throws spend refusals instead of returning null, before the provider is called', async () => {
    gate = recordingSpendGate({ refuse: async () => { throw spendRefusal('SPEND_LIMIT'); } }); __setSpendGateForTests(gate);
    const fetch = vi.fn(), usage = recorder();
    await expect(embedText('x', { apiKey: 'k', fetch, usage, userId: USER })).rejects.toMatchObject({ code: 'SPEND_LIMIT', status: 429 });
    await expect(embedBatch(['x'], { apiKey: 'k', fetch, usage, userId: USER })).rejects.toMatchObject({ code: 'SPEND_LIMIT' });
    expect(fetch).not.toHaveBeenCalled(); expect(usage.rows).toEqual([]);
  });
  it('the production gate refuses an embedding without a tenant', async () => {
    const db = { rpc: vi.fn() }; __setSpendGateForTests(rpcSpendGate(async () => db));
    const fetch = vi.fn();
    await expect(embedText('x', { apiKey: 'k', fetch, usage: recorder() })).rejects.toMatchObject({ code: 'SPEND_LIMIT_MISSING' });
    expect(db.rpc).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
});
