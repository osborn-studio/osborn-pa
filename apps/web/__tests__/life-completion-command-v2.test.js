import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), client: vi.fn() }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: mocks.auth }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: mocks.client }));
import * as route from '../app/api/life/completion/v2/route.js';
import { completeLifeCommandV2, LifeCompletionV2Error } from '../app/api/lib/services/life-completion-command-v2.js';
const { POST } = route;
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SOURCE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EVENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PREVIOUS = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BEFORE = '2026-09-13T20:34:56.123456+08:00';
const AFTER = '2026-09-13T12:34:56.123457Z';
const command = (extra = {}) => ({ source: 'goal', sourceId: SOURCE, done: true, eventUuid: EVENT,
  expectedUpdatedAt: BEFORE, predecessorUuid: null, ...extra });
function receipt(input = command()) {
  const row = { id: input.sourceId.toLowerCase(), done: input.done, status: input.done ? 'done' : 'scheduled',
    updated_at: AFTER, completion_event_uuid: input.eventUuid.toLowerCase() };
  return { version: 2, event_uuid: row.completion_event_uuid, source: input.source, source_id: row.id,
    done: input.done, apply_links: input.applyLinks ?? true, predecessor_uuid: input.predecessorUuid?.toLowerCase() ?? null,
    resolved_expected_updated_at: '2026-09-13T12:34:56.123456Z',
    goals: input.source === 'goal' ? [{ ...row, status: input.done ? 'done' : 'blocked',
      done_at: input.done ? AFTER : null, previous_work_status: 'blocked', reopened_from: null }] : [],
    events: input.source === 'event' ? [row] : [] };
}
const request = (input = command(), headers = {}) => raw(JSON.stringify(input), headers);
const raw = (body, headers = {}) => new Request('http://localhost/api/life/completion/v2', {
  method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/json', ...headers }, body,
});
async function expectError(req, status, code) {
  const result = await POST(req);
  expect(result.status).toBe(status);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  const body = await result.json();
  expect(Object.keys(body)).toEqual(['error']); expect(Object.keys(body.error)).toEqual(['code', 'message']);
  expect(body.error.code).toBe(code); expect(body.error.message).toEqual(expect.any(String));
  expect(JSON.stringify(body)).not.toMatch(/secret|SQL|foreign|aaaaaaaa|bbbbbbbb/);
}
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'owner');
  vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', '');
  mocks.auth.mockResolvedValue({ userId: OWNER }); mocks.client.mockReturnValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: receipt(), error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('v2 real route/service with mocked auth and RPC (no HTTP or DB proof)', () => {
  it('exports POST only; other HTTP methods remain framework-owned', () => {
    expect(Object.keys(route).sort()).toEqual(['POST', 'dynamic', 'runtime']);
  });
  it('sends eight explicit args, normalized UUIDs, authenticated principal and original timestamp', async () => {
    mocks.auth.mockResolvedValue({ userId: OWNER.toUpperCase() });
    const input = command({ sourceId: SOURCE.toUpperCase(), eventUuid: EVENT.toUpperCase() });
    const req = request(input); const result = await POST(req);
    expect(result.status).toBe(200); expect(await result.json()).toEqual(receipt());
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mocks.auth).toHaveBeenCalledExactlyOnceWith(req);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('life_complete_command_v2', {
      p_user: OWNER, p_source: 'goal', p_source_id: SOURCE, p_done: true, p_event_uuid: EVENT,
      p_expected_updated_at: BEFORE, p_predecessor_uuid: null, p_apply_links: true,
    });
  });
  it('passes a predecessor/event/reopen/no-links command unchanged except UUID case', async () => {
    const input = command({ source: 'event', done: false, expectedUpdatedAt: null,
      predecessorUuid: PREVIOUS.toUpperCase(), applyLinks: false });
    const original = receipt(input); mocks.rpc.mockResolvedValue({ data: original });
    expect(await completeLifeCommandV2(input, OTHER)).toBe(original);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('life_complete_command_v2', {
      p_user: OTHER, p_source: 'event', p_source_id: SOURCE, p_done: false, p_event_uuid: EVENT,
      p_expected_updated_at: null, p_predecessor_uuid: PREVIOUS, p_apply_links: false,
    });
  });
  it.each([null, undefined, '', 'invalid'])('authenticates before touching headers/body for identity %s', async userId => {
    mocks.auth.mockResolvedValue({ userId }); vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'off');
    const req = { get headers() { throw new Error('secret parse'); }, get body() { throw new Error('secret body'); } };
    await expectError(req, 401, 'UNAUTHORIZED'); expect(mocks.client).not.toHaveBeenCalled();
  });
  it.each(['off', '', 'unknown', 'excluded', 'production-on'])('gates %s before touching headers/body', async mode => {
    if (mode === 'excluded') mocks.auth.mockResolvedValue({ userId: OTHER });
    else if (mode === 'production-on') { vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'on'); }
    else vi.stubEnv('LIFE_COMPLETION_COMMANDS', mode);
    const req = { get headers() { throw new Error('secret parse'); }, get body() { throw new Error('secret body'); } };
    await expectError(req, 404, 'NOT_FOUND'); expect(mocks.client).not.toHaveBeenCalled();
  });
  it('uses resolved allowlisted principal and ignores spoofing query/header identities', async () => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'allowlist'); vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', OTHER);
    mocks.auth.mockResolvedValue({ userId: OTHER });
    const req = new Request(`http://localhost/api/life/completion/v2?userId=${OWNER}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-id': OWNER }, body: JSON.stringify(command()) });
    expect((await POST(req)).status).toBe(200); expect(mocks.rpc.mock.calls[0][1].p_user).toBe(OTHER);
  });
  it.each([null, [], {}, command({ userId: OWNER }), command({ userId: OTHER }), command({ unknown: true }),
    command({ done: 1 }), command({ expectedUpdatedAt: null }), command({ predecessorUuid: PREVIOUS }),
    command({ predecessorUuid: undefined }), command({ expectedUpdatedAt: undefined }),
    command({ eventUuid: undefined }), command({ applyLinks: 'false' }),
    command({ expectedUpdatedAt: '2026-02-30T00:00:00Z' })])('rejects malformed/spoofed request %# before client/RPC', async input => {
    await expectError(request(input), 400, 'INVALID_COMMAND'); expect(mocks.client).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['text/plain', 'application/jsonp', 'application/json-patch+json', 'application/jsonx', ''])('requires exact JSON media type: %s', async type => {
    await expectError(request(command(), { 'Content-Type': type }), 400, 'INVALID_COMMAND'); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('rejects malformed JSON, missing body and failed streams safely', async () => {
    await expectError(raw('{'), 400, 'INVALID_COMMAND'); await expectError(raw(null), 400, 'INVALID_COMMAND');
    await expectError(raw(new ReadableStream({ pull(c) { c.error(new Error('secret')); } })), 400, 'INVALID_COMMAND');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('accepts exactly 16 KiB and rejects excess multibyte streamed bytes', async () => {
    expect((await POST(raw(JSON.stringify(command()).padEnd(16384), { 'Content-Type': 'application/json; charset=utf-8' }))).status).toBe(200);
    mocks.rpc.mockClear(); await expectError(request(command({ extra: '界'.repeat(6000) })), 413, 'BODY_TOO_LARGE');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('cancels oversized streaming input even with a lying content-length', async () => {
    const cancel = vi.fn(); let reads = 0;
    const body = new ReadableStream({ pull(c) { reads++; c.enqueue(new Uint8Array(9000)); }, cancel });
    await expectError(raw(body, { 'Content-Length': '1' }), 413, 'BODY_TOO_LARGE');
    expect(cancel).toHaveBeenCalledTimes(1); expect(reads).toBeLessThanOrEqual(3); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('replays the original frozen snapshot after a later command without lookup or reconstruction', async () => {
    const original = receipt(); Object.freeze(original.goals[0]); Object.freeze(original.goals); Object.freeze(original.events); Object.freeze(original);
    const reopen = command({ eventUuid: PREVIOUS, done: false, expectedUpdatedAt: AFTER });
    const newer = receipt(reopen); newer.resolved_expected_updated_at = AFTER; newer.goals[0].updated_at = '2026-09-13T12:34:56.123458Z';
    mocks.rpc.mockResolvedValueOnce({ data: original }).mockResolvedValueOnce({ data: newer }).mockResolvedValueOnce({ data: original });
    expect(await completeLifeCommandV2(command(), OWNER)).toBe(original);
    expect(await completeLifeCommandV2(reopen, OWNER)).toBe(newer);
    expect(await completeLifeCommandV2(command(), OWNER)).toBe(original);
    expect(mocks.rpc).toHaveBeenCalledTimes(3); expect(mocks.rpc.mock.calls[2]).toEqual(mocks.rpc.mock.calls[0]);
  });
  it('returns the original HTTP snapshot on replay and suppresses it if RPC ownership checks fail', async () => {
    const original = receipt();
    mocks.rpc.mockResolvedValueOnce({ data: original }).mockResolvedValueOnce({ data: original })
      .mockResolvedValueOnce({ data: original, error: { code: 'P0001', message: 'LINK_OWNERSHIP_CONFLICT' } });
    const first = await (await POST(request())).text();
    expect(await (await POST(request())).text()).toBe(first);
    await expectError(request(), 409, 'LINK_OWNERSHIP_CONFLICT');
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
  });
  it('does not cache another authenticated user\'s receipt under the same command UUID', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: receipt() })
      .mockResolvedValueOnce({ error: { code: 'P0002', message: 'NOT_FOUND' } });
    expect(await completeLifeCommandV2(command(), OWNER)).toEqual(receipt());
    await expect(completeLifeCommandV2(command(), OTHER)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1][1]).toEqual({ ...mocks.rpc.mock.calls[0][1], p_user: OTHER });
  });
  it('delegates concurrent identical requests independently, with one RPC each and no implicit retry', async () => {
    const input = Object.freeze(command()); const original = receipt();
    let resolve; const pending = new Promise(r => { resolve = r; }); mocks.rpc.mockReturnValue(pending);
    const first = completeLifeCommandV2(input, OWNER); const second = completeLifeCommandV2(input, OWNER);
    expect(mocks.rpc).toHaveBeenCalledTimes(2); expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    resolve({ data: original }); expect(await Promise.all([first, second])).toEqual([original, original]);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
  it('validates user and request on direct service calls before configuration access', async () => {
    await expect(completeLifeCommandV2(command(), 'invalid')).rejects.toBeInstanceOf(LifeCompletionV2Error);
    await expect(completeLifeCommandV2(command({ userId: OTHER }), OWNER)).rejects.toMatchObject({ code: 'INVALID_COMMAND', status: 400 });
    expect(mocks.client).not.toHaveBeenCalled();
  });
});

describe('v2 typed RPC errors and redaction', () => {
  it.each([['INVALID_COMMAND', '22023', 400], ['NOT_FOUND', 'P0002', 404],
    ...['IDEMPOTENCY_CONFLICT', 'VERSION_CONFLICT', 'LINK_OWNERSHIP_CONFLICT', 'PREDECESSOR_UNKNOWN', 'PREDECESSOR_MISMATCH'].map(code => [code, 'P0001', 409]),
    ['TEMPORARILY_UNAVAILABLE', '55000', 503]])('trusts exact %s / %s only', async (message, code, status) => {
    mocks.rpc.mockResolvedValue({ data: { secret: true }, error: { message, code, details: 'SQL secret', hint: OTHER } });
    await expectError(request(), status, message); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([['P0001', 'VERSION_CONFLICT secret'], ['P0002', 'SQL secret'], ['22023', 'SQL secret'],
    ['XX000', 'NOT_FOUND'], ['55000', 'SQL secret'], ['', 'unexpected internal failure'], ['P0001', 'toString']])('does not trust unmatched pair %s / %s', async (code, message) => {
    mocks.rpc.mockResolvedValue({ error: { code, message, details: 'secret' } });
    await expectError(request(), 500, 'INTERNAL_ERROR'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each(['08006', '40001', '40P01', '53300', '53400', '57014', '57P01', '57P02', '57P03',
    'PGRST000', 'PGRST001', 'PGRST002', 'PGRST202'])('redacts retryable %s without retrying', async code => {
    mocks.rpc.mockResolvedValue({ error: { code, message: 'SQL secret' } });
    await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each(['TypeError: fetch failed', 'FetchError: request failed', 'AbortError: aborted'])('handles resolved transport error %s', async message => {
    mocks.rpc.mockResolvedValue({ error: { code: '', message } });
    await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([new TypeError('fetch failed secret'), Object.assign(new Error('secret'), { name: 'AbortError' }),
    Object.assign(new Error('secret'), { code: 'ECONNRESET' }), Object.assign(new Error('secret'), { cause: { code: 'ENOTFOUND' } })])('handles thrown transport failure %# without retry', async error => {
    mocks.rpc.mockRejectedValue(error); await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('redacts unknown throws', async () => {
    mocks.rpc.mockRejectedValue(new Error('SQL secret')); await expectError(request(), 500, 'INTERNAL_ERROR'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([null, {}, { rpc: null }])('rejects invalid configuration %#', async client => {
    mocks.client.mockReturnValue(client); await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE'); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('redacts thrown configuration and auth errors', async () => {
    mocks.client.mockImplementation(() => { throw new Error('secret config'); });
    await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE');
    mocks.auth.mockRejectedValue(new Error('secret auth')); await expectError(request(), 500, 'INTERNAL_ERROR');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([null, undefined, [], {}, { ...receipt(), version: 1 }, { ...receipt(), goals: [] },
    { ...receipt(), secret: true }, { ...receipt(), resolved_expected_updated_at: null }])('rejects empty/malformed receipt %#', async data => {
    mocks.rpc.mockResolvedValue({ data }); await expectError(request(), 500, 'INTERNAL_ERROR'); expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});
