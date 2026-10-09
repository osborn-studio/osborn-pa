import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), client: vi.fn() }));
vi.mock('../app/api/lib/auth/resolve-user.js', async (original) => ({
  ...await original(), resolveAuthorizedUser: mocks.auth,
}));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: mocks.client }));
import { POST } from '../app/api/life/completion/route.js';
import { lifeCompletionCommandsEnabled } from '../app/api/lib/services/life-completion-rollout.js';
import { completeLifeCommand } from '../app/api/lib/services/life-completion-command.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const EVENT = '44444444-4444-4444-8444-444444444444';
const UPDATED = '2026-09-13T12:34:56.123456+00:00';
const command = (extra = {}) => ({ source: 'goal', sourceId: SOURCE, done: true, eventUuid: EVENT, ...extra });
function receipt(input = command()) {
  const row = { id: input.sourceId, done: input.done, status: input.done ? 'done' : 'todo',
    updated_at: UPDATED, completion_event_uuid: input.eventUuid };
  return { version: 1, event_uuid: input.eventUuid, source: input.source, source_id: input.sourceId,
    done: input.done, apply_links: input.applyLinks ?? true,
    goals: input.source === 'goal' ? [{ ...row, done_at: input.done ? UPDATED : null, previous_work_status: 'todo', reopened_from: null }] : [],
    events: input.source === 'event' ? [row] : [] };
}
function request(body = command(), headers = {}) {
  return new Request('http://localhost/api/life/completion', { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
async function expectError(req, status, code) {
  const response = await POST(req);
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body = await response.json();
  expect(body.error.code).toBe(code);
  expect(body.error.message).toEqual(expect.any(String));
  expect(JSON.stringify(body)).not.toMatch(/SQL|secret|foreign|11111111|22222222/);
  return body;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'owner');
  vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', '');
  vi.stubEnv('OWNER_USER_ID', OWNER);
  mocks.auth.mockResolvedValue({ userId: OWNER, source: 'session' });
  mocks.client.mockReturnValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: receipt(), error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('completion rollout uses authenticated UUIDs only', () => {
  it.each([undefined, null, '', 'invalid', 42])('rejects missing/invalid identity %s', (id) => {
    expect(lifeCompletionCommandsEnabled(id)).toBe(false);
  });
  it.each(['', 'off', 'true', 'enabled', 'garbage'])('stays dark for %s', (mode) => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', mode);
    expect(lifeCompletionCommandsEnabled(OWNER)).toBe(false);
  });
  it('allows only owner, with canonical case comparison', () => {
    expect(lifeCompletionCommandsEnabled(OWNER)).toBe(true);
    expect(lifeCompletionCommandsEnabled(OTHER)).toBe(false);
    vi.stubEnv('OWNER_USER_ID', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA');
    expect(lifeCompletionCommandsEnabled('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(true);
    vi.stubEnv('OWNER_USER_ID', 'invalid');
    expect(lifeCompletionCommandsEnabled(OWNER)).toBe(false);
  });
  it('uses an explicit UUID allowlist without implicitly admitting owner', () => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'allowlist');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', `invalid, ${OTHER}`);
    expect(lifeCompletionCommandsEnabled(OTHER)).toBe(true);
    expect(lifeCompletionCommandsEnabled(OWNER)).toBe(false);
  });
  it.each(['development', 'test', 'production', 'preview', ''])('bounds on mode in %s', (env) => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'on'); vi.stubEnv('NODE_ENV', env);
    expect(lifeCompletionCommandsEnabled(OTHER)).toBe(['development', 'test'].includes(env));
    expect(lifeCompletionCommandsEnabled()).toBe(false);
  });
});

describe('actual POST and service with injected auth and RPC (not HTTP/PostgreSQL proof)', () => {
  it('authenticates the request then calls exactly one RPC with exact args and microseconds', async () => {
    const input = command({ expectedUpdatedAt: '2026-09-13T20:34:56.123456+08:00' });
    const req = request(input); const response = await POST(req);
    expect(mocks.auth).toHaveBeenCalledExactlyOnceWith(req);
    expect(mocks.client).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('life_complete_command', {
      p_user: OWNER, p_source: 'goal', p_source_id: SOURCE, p_done: true, p_event_uuid: EVENT,
      p_expected_updated_at: input.expectedUpdatedAt, p_apply_links: true,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual(receipt());
  });
  it('maps event/reopen/null precondition/false link mode through the actual service', async () => {
    const input = command({ source: 'event', done: false, applyLinks: false, expectedUpdatedAt: null });
    mocks.rpc.mockResolvedValue({ data: receipt(input), error: null });
    expect(await completeLifeCommand(input, OTHER)).toEqual(receipt(input));
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('life_complete_command', {
      p_user: OTHER, p_source: 'event', p_source_id: SOURCE, p_done: false, p_event_uuid: EVENT,
      p_expected_updated_at: null, p_apply_links: false,
    });
  });
  it('returns 404 for disabled/excluded authenticated callers before reading JSON', async () => {
    mocks.auth.mockResolvedValue({ userId: OTHER, source: 'session' });
    await expectError(request(null), 404, 'NOT_FOUND');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', '');
    mocks.auth.mockResolvedValue({ userId: OWNER, source: 'session' });
    await expectError(request(null), 404, 'NOT_FOUND');
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it.each([null, undefined, '', 'invalid'])('returns 401 with identity %s, with no owner fallback', async (userId) => {
    mocks.auth.mockResolvedValue({ userId, source: null });
    await expectError(request(), 401, 'UNAUTHORIZED');
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('rejects production on even when the caller is owner and public flags are set', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'on');
    vi.stubEnv('NEXT_PUBLIC_LIFE_COMPLETION_COMMANDS', 'on');
    await expectError(request(), 404, 'NOT_FOUND');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['owner', 'allowlist'])('supports explicit production %s activation', async (mode) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', mode);
    vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', OWNER);
    expect((await POST(request())).status).toBe(200);
  });
  it('checks allowlist against resolved user, not owner', async () => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'allowlist');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', OTHER);
    mocks.auth.mockResolvedValue({ userId: OTHER, source: 'session' });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1].p_user).toBe(OTHER);
  });
  it.each(['goal', 'event'])('passes foreign %s requests to the owner-scoped RPC and exposes only NOT_FOUND', async (source) => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'allowlist');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', OTHER);
    mocks.auth.mockResolvedValue({ userId: OTHER, source: 'session' });
    // Boundary stub, not a database ownership assertion: inspect the user sent
    // to the RPC and model its reviewed denial for a source owned by OWNER.
    mocks.rpc.mockImplementation(async (name, args) => {
      expect(args.p_user).toBe(OTHER);
      expect(args.p_source_id).toBe(SOURCE);
      return { data: { user_id: OWNER, title: 'secret' },
        error: { code: 'P0002', message: 'NOT_FOUND', details: OWNER } };
    });
    await expectError(request(command({ source })), 404, 'NOT_FOUND');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not cache a receipt across authenticated users sharing a command UUID', async () => {
    vi.stubEnv('LIFE_COMPLETION_COMMANDS', 'allowlist');
    vi.stubEnv('LIFE_COMPLETION_COMMANDS_ALLOWLIST', `${OWNER},${OTHER}`);
    mocks.rpc.mockImplementation(async (name, args) => args.p_user === OWNER
      ? { data: receipt() }
      : { error: { code: 'P0002', message: 'NOT_FOUND' } });
    expect((await POST(request())).status).toBe(200);
    mocks.auth.mockResolvedValue({ userId: OTHER, source: 'session' });
    await expectError(request(), 404, 'NOT_FOUND');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1][1]).toEqual({ ...mocks.rpc.mock.calls[0][1], p_user: OTHER });
  });
  it.each([
    null, [], 'text', {}, command({ userId: OTHER }), command({ extra: true }),
    command({ source: 'task' }), command({ sourceId: 'bad' }), command({ done: 1 }),
    command({ eventUuid: undefined }), command({ eventUuid: 'bad' }), command({ applyLinks: null }),
    command({ applyLinks: 'false' }), command({ expectedUpdatedAt: 123 }),
    ...['infinity', '-infinity', '2026-02-30T00:00:00Z', '2026-09-13', '2026-09-13T00:00:00',
      '2026-09-13T24:00:00Z', '2026-09-13T00:00:60Z', '2026-09-13T00:00:00.1234567Z',
      '2026-09-13T00:00:00+25:00'].map(expectedUpdatedAt => command({ expectedUpdatedAt })),
  ])('rejects malformed/unknown command %# before RPC', async (input) => {
    await expectError(request(input), 400, 'INVALID_COMMAND');
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('rejects malformed JSON and non-JSON media type', async () => {
    await expectError(new Request('http://localhost/api/life/completion', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{' }), 400, 'INVALID_COMMAND');
    await expectError(request(command(), { 'Content-Type': 'text/plain' }), 400, 'INVALID_COMMAND');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('accepts exactly 16 KiB and rejects larger multibyte JSON without a content-length', async () => {
    const json = JSON.stringify(command());
    const atLimit = new Request('http://localhost/api/life/completion', { method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: json.padEnd(16384) });
    expect((await POST(atLimit)).status).toBe(200);
    mocks.rpc.mockClear();
    await expectError(request(command({ extra: '界'.repeat(6000) })), 413, 'BODY_TOO_LARGE');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('handles stream failures as sanitized invalid requests', async () => {
    const body = new ReadableStream({ pull(controller) { controller.error(new Error('secret stream')); } });
    await expectError(new Request('http://localhost/api/life/completion', { method: 'POST', duplex: 'half',
      headers: { 'Content-Type': 'application/json' }, body }), 400, 'INVALID_COMMAND');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('limits streamed bytes even with a lying content-length, before parsing', async () => {
    const cancel = vi.fn(); let reads = 0;
    const stream = new ReadableStream({ pull(controller) { reads++; controller.enqueue(new Uint8Array(9000)); }, cancel });
    await expectError(new Request('http://localhost/api/life/completion', { method: 'POST', duplex: 'half',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '1' }, body: stream }), 413, 'BODY_TOO_LARGE');
    expect(cancel).toHaveBeenCalledTimes(1); expect(reads).toBeLessThanOrEqual(3);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('returns identical original receipt on retry after later state, preserving the client UUID', async () => {
    const input = command({ expectedUpdatedAt: '2026-09-13T12:34:55.987654+00:00' });
    const original = receipt(input); const reopened = command({ done: false, eventUuid: '55555555-5555-4555-8555-555555555555' });
    mocks.rpc.mockResolvedValueOnce({ data: original }).mockResolvedValueOnce({ data: receipt(reopened) })
      .mockResolvedValueOnce({ data: original });
    const first = await (await POST(request(input))).text();
    expect((await POST(request(reopened))).status).toBe(200);
    expect(await (await POST(request(input))).text()).toBe(first);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc.mock.calls[2]).toEqual(mocks.rpc.mock.calls[0]);
  });
  it('returns an untouched frozen receipt with linked snapshots and their original microseconds', async () => {
    const original = receipt();
    original.events.push({ id: OTHER, done: true, status: 'done',
      updated_at: '2026-09-13T12:34:56.123457+00:00', completion_event_uuid: EVENT });
    for (const row of [...original.goals, ...original.events]) Object.freeze(row);
    Object.freeze(original.goals); Object.freeze(original.events); Object.freeze(original);
    mocks.rpc.mockResolvedValue({ data: original });
    expect(await completeLifeCommand(command(), OWNER)).toBe(original);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('suppresses a formerly valid receipt when replay reports changed target ownership', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: receipt() }).mockResolvedValueOnce({
      data: { ...receipt(), user_id: OTHER },
      error: { code: 'P0001', message: 'LINK_OWNERSHIP_CONFLICT', details: OTHER },
    });
    expect((await POST(request())).status).toBe(200);
    await expectError(request(), 409, 'LINK_OWNERSHIP_CONFLICT');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  });
  it.each([
    ['INVALID_COMMAND', '22023', 400], ['NOT_FOUND', 'P0002', 404],
    ['IDEMPOTENCY_CONFLICT', 'P0001', 409], ['VERSION_CONFLICT', 'P0001', 409],
    ['LINK_OWNERSHIP_CONFLICT', 'P0001', 409],
  ])('sanitizes RPC %s and never retries', async (message, code, status) => {
    mocks.rpc.mockResolvedValue({ data: { secret: OTHER }, error: { message, code, details: 'SQL secret foreign', hint: OTHER } });
    await expectError(request(), status, message);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([['08006', 503, 'TEMPORARILY_UNAVAILABLE'], ['PGRST202', 503, 'TEMPORARILY_UNAVAILABLE'],
    ['40001', 503, 'TEMPORARILY_UNAVAILABLE'], ['XX000', 500, 'INTERNAL_ERROR']])('maps %s safely', async (code, status, expected) => {
    mocks.rpc.mockResolvedValue({ error: { code, message: 'SQL secret' } });
    await expectError(request(), status, expected);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not retry an unknown thrown error or leak its message', async () => {
    mocks.rpc.mockRejectedValue(new Error('SQL secret'));
    await expectError(request(), 500, 'INTERNAL_ERROR');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([null, [], {}, { ...receipt(), event_uuid: OTHER }, { ...receipt(), user_id: OTHER },
    { ...receipt(), goals: [{ ...receipt().goals[0], title: 'secret' }] },
    { ...receipt(), goals: [{ ...receipt().goals[0], updated_at: new Date(UPDATED) }] },
    { ...receipt(), goals: [] }, { ...receipt(), extra: 1n }])('rejects unsafe/malformed RPC result %#', async (data) => {
    mocks.rpc.mockResolvedValue({ data });
    await expectError(request(), 500, 'INTERNAL_ERROR');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('rejects cyclic RPC results safely', async () => {
    const data = receipt(); data.goals[0].previous_work_status = data;
    mocks.rpc.mockResolvedValue({ data });
    await expectError(request(), 500, 'INTERNAL_ERROR');
  });
  it('reports unavailable service configuration safely', async () => {
    mocks.client.mockImplementation(() => { throw new Error('secret config'); });
    await expectError(request(), 503, 'TEMPORARILY_UNAVAILABLE');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('requires identity and a valid command even for direct service calls', async () => {
    await expect(completeLifeCommand(command(), null)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    await expect(completeLifeCommand(command({ userId: OTHER }), OWNER)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('preserves uppercase request UUIDs in RPC args and accepts canonical receipt UUIDs', async () => {
    const eventUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    mocks.rpc.mockResolvedValue({ data: receipt(command({ eventUuid })) });
    expect((await POST(request(command({ eventUuid: eventUuid.toUpperCase() })))).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1].p_event_uuid).toBe(eventUuid.toUpperCase());
  });
  it('accepts leap days and optional timestamps without manufacturing a precondition', async () => {
    for (const expectedUpdatedAt of [undefined, null, '2024-02-29T23:59:59.000001-08:00']) {
      expect((await POST(request(command({ expectedUpdatedAt })))).status).toBe(200);
      expect(mocks.rpc.mock.lastCall[1].p_expected_updated_at).toBe(expectedUpdatedAt ?? null);
    }
  });
  it('uses real session identity before integration mapping and never falls back after session failure', async () => {
    const { resolveAuthorizedUser } = await vi.importActual('../app/api/lib/auth/resolve-user.js');
    const getUser = vi.fn().mockResolvedValue({ data: { user: { id: OTHER } } });
    const deps = { getServerSupabaseImpl: async () => ({ auth: { getUser } }), ownerUserId: OWNER,
      integrationToken: 'private-integration' };
    mocks.auth.mockImplementation(req => resolveAuthorizedUser(req, deps));
    // P0-b1 (I9): OTHER's session next to the owner's private bearer is a PRINCIPAL_CONFLICT refusal, never the owner.
    await expectError(request(command(), { Authorization: 'Bearer private-integration' }), 401, 'UNAUTHORIZED');
    await expectError(request(command()), 404, 'NOT_FOUND');
    getUser.mockRejectedValue(new Error('secret auth failure'));
    await expectError(request(), 401, 'UNAUTHORIZED');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('uses real auth resolution to reject inbox/cron and accept private integration as owner', async () => {
    const { resolveAuthorizedUser } = await vi.importActual('../app/api/lib/auth/resolve-user.js');
    const deps = { getServerSupabaseImpl: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
      ownerUserId: OWNER, inboxToken: 'public-inbox', integrationToken: 'private-integration', cronSecret: 'cron-test' };
    mocks.auth.mockImplementation(req => resolveAuthorizedUser(req, deps));
    await expectError(request(command(), { Authorization: 'Bearer public-inbox' }), 401, 'UNAUTHORIZED');
    await expectError(request(command(), { 'x-cron-secret': 'cron-test' }), 401, 'UNAUTHORIZED');
    await expectError(new Request('http://localhost/api/life/completion?secret=cron-test', { method: 'POST' }), 401, 'UNAUTHORIZED');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await POST(request(command(), { Authorization: 'Bearer private-integration' }))).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1].p_user).toBe(OWNER);
  });
});


describe('Supabase resolved transport failures', () => {
  it.each(['TypeError: fetch failed', 'FetchError: request failed', 'AbortError: operation aborted'])('maps %s to 503 without retry', async message => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '', message, details: '', hint: '' } });
    await expectError(request(),503,'TEMPORARILY_UNAVAILABLE');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not classify an arbitrary code-less server failure as transport', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '', message: 'unexpected internal failure' } });
    await expectError(request(),500,'INTERNAL_ERROR');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});
