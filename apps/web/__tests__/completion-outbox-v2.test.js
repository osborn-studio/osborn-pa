// Dexie + fake IndexedDB and HTTP doubles: behavioral coverage, NOT native browser/RPC proof.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCompletionOutbox } from '../lib/local/completion-outbox.js';

const PRINCIPAL = '11111111-1111-4111-8111-111111111111';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REMOTE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STAMP = '2026-09-14T01:02:03.123456+00:00';
const ADVANCED = '2026-09-14T01:02:03.123457+00:00';
const AFTER_B = '2026-09-14T01:02:03.123458+00:00';
const AFTER_C = '2026-09-14T01:02:03.123459+00:00';
const DB = `osborn_pa_completion_outbox_v1:${PRINCIPAL}`;
const v1 = (patch = {}) => ({ source: 'goal', sourceId: SOURCE, done: true,
  eventUuid: A, expectedUpdatedAt: STAMP, applyLinks: true, ...patch });
const v2 = (patch = {}) => ({ ...v1(), predecessorUuid: null, ...patch });
const dependent = (eventUuid = B, predecessorUuid = A, patch = {}) =>
  v2({ eventUuid, predecessorUuid, expectedUpdatedAt: null, ...patch });
function receipt(command, version) {
  // Consistent synthetic A -> B -> C tokens; these are HTTP fixtures, not an RPC emulator.
  const resolved = command.expectedUpdatedAt ?? (command.predecessorUuid === A ? ADVANCED
    : command.predecessorUuid === B ? AFTER_B : STAMP);
  const advanced = resolved === STAMP ? ADVANCED : resolved === ADVANCED ? AFTER_B : AFTER_C;
  const row = { id: command.sourceId, done: command.done,
    status: command.done ? 'done' : command.source === 'event' ? 'scheduled' : 'todo',
    updated_at: advanced, completion_event_uuid: command.eventUuid };
  return { version, event_uuid: command.eventUuid, source: command.source,
    source_id: command.sourceId, done: command.done, apply_links: command.applyLinks,
    goals: command.source === 'goal' ? [{ ...row, done_at: command.done ? advanced : null,
      previous_work_status: null, reopened_from: null }] : [],
    events: command.source === 'event' ? [row] : [],
    ...(version === 2 ? { predecessor_uuid: command.predecessorUuid,
      resolved_expected_updated_at: resolved } : {}) };
}
const response = data => ({ ok: true, status: 200, json: async () => data });
const rejected = (code = 'IDEMPOTENCY_CONFLICT') => ({ ok: false, status: 409,
  json: async () => ({ error: { code } }) });
let instances, fetcher;
function queue(protocolVersion = 2, options = {}) {
  const q = createCompletionOutbox({ principalId: PRINCIPAL, getActivePrincipal: () => PRINCIPAL,
    getAuthenticatedUser: async () => ({ id: PRINCIPAL }), fetcher,
    ...(protocolVersion === 'default' ? {} : { protocolVersion }), ...options });
  instances.push(q); return q;
}
async function stored(work) {
  const db = new Dexie(DB); db.version(1).stores({ commands: '++seq, &eventUuid, status' });
  try { return await work(db.commands, db); } finally { db.close(); }
}
const patchRow = (id, patch) => stored(table => table.where('eventUuid').equals(id).modify(patch));
const bodies = () => stored(async table => (await table.orderBy('seq').toArray()).map(row => row.body));
beforeEach(() => {
  instances = [];
  fetcher = vi.fn(async (url, init) => response(receipt(JSON.parse(init.body), url.endsWith('/v2') ? 2 : 1)));
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  await Promise.all(instances.map(q => q.close())); await Dexie.delete(DB);
});

describe('causal v2 transport (fake-IDB, not native proof)', () => {
  it.each([null, undefined, 0, 3, '2', false])('rejects explicit invalid factory protocol %j', protocol => {
    expect(() => queue(2, { protocolVersion: protocol })).toThrow('INVALID_OPTIONS');
  });
  it('defaults enqueue to v1 and replays a legacy missing-protocol row through a v2 factory', async () => {
    const q = queue('default'); expect((await q.enqueue(v1())).protocolVersion).toBe(1);
    await patchRow(A, row => { delete row.protocolVersion; }); await q.close();
    const reopened = queue(); expect((await reopened.read(A)).protocolVersion).toBe(1);
    expect((await reopened.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[0][0]).toBe('/api/life/completion');
    expect(await stored((_table, db) => db.verno)).toBe(1);
  });
  it.each([1, 2])('mixed protocols use persisted FIFO/routes through factory %s', async protocol => {
    const old = queue(1), modern = queue();
    await old.enqueue(v1()); await modern.enqueue(dependent());
    await old.enqueue(v1({ eventUuid: C, sourceId: OTHER }));
    const immutable = await bodies(); await old.close(); await modern.close();
    const reopened = queue(protocol);
    expect((await reopened.list()).map(row => row.protocolVersion)).toEqual([1, 2, 1]);
    for (let i = 0; i < 3; i++) expect((await reopened.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/life/completion', '/api/life/completion/v2', '/api/life/completion']);
    expect(fetcher.mock.calls.map(([, init]) => init.body)).toEqual(immutable);
    expect(await bodies()).toEqual(immutable);
  });
  it('offline done/reopen/done keeps all bodies stable across reopen and lost-response replay', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const auth = vi.fn(async () => ({ id: PRINCIPAL })), q = queue(2, { getAuthenticatedUser: auth });
    const inputs = [v2(), dependent(B, A, { done: false }), dependent(C, B)];
    for (const input of inputs) await q.enqueue(input);
    const immutable = await bodies(); expect(auth).not.toHaveBeenCalled();
    expect((await q.replayNext()).reason).toBe('OFFLINE'); expect(fetcher).not.toHaveBeenCalled();
    await q.close(); vi.stubGlobal('navigator', { onLine: true });
    const reopened = queue(1);
    // Simulates a lost response only; does not claim a real RPC committed.
    fetcher.mockRejectedValueOnce(new TypeError('lost response'));
    expect((await reopened.replayNext()).state).toBe('retryable');
    for (let i = 0; i < 3; i++) expect((await reopened.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls.map(([, init]) => init.body)).toEqual([immutable[0], ...immutable]);
    expect(await bodies()).toEqual(immutable);
    expect((await reopened.list()).map(row => row.command.done)).toEqual([true, false, true]);
  });
  it.each([
    { expectedUpdatedAt: null }, { predecessorUuid: A }, { predecessorUuid: undefined },
    { expectedUpdatedAt: undefined }, { extra: true },
  ])('uses the exact shared v2 request contract %j', async patch => {
    await expect(queue().enqueue(v2(patch))).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires both own precondition keys and preserves normalization without invoking getters', async () => {
    const q = queue();
    for (const key of ['predecessorUuid', 'expectedUpdatedAt']) {
      const input = v2(); delete input[key];
      await expect(q.enqueue(input)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    }
    const getter = vi.fn(() => null), accessor = v2();
    Object.defineProperty(accessor, 'predecessorUuid', { get: getter, enumerable: true });
    await expect(q.enqueue(accessor)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    expect(getter).not.toHaveBeenCalled();
    const input = v2({ eventUuid: A.toUpperCase() }); delete input.applyLinks;
    expect((await q.enqueue(input)).command).toEqual(v2());
  });
  it('checks both protocol and immutable body before any dependency guard', async () => {
    const old = queue(1), modern = queue(); await old.enqueue(v1());
    // Seed byte-identical body with the opposite protocol to isolate the protocol comparison.
    const normalized = (await modern.enqueue(v2({ eventUuid: B, sourceId: OTHER }))).command;
    await patchRow(B, { protocolVersion: 1 });
    await expect(modern.enqueue(normalized)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await patchRow(B, { protocolVersion: 2 });
    await expect(modern.enqueue({ ...normalized, done: false })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await modern.enqueue(normalized)).seq).toBe(2);
    await expect(modern.enqueue(v2())).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it.each(['pending', 'in_flight', 'blocked'])('requires newest NONTERMINAL same-source predecessor (%s)', async status => {
    const q = queue(); await q.enqueue(v2()); await q.enqueue(dependent());
    await patchRow(B, { status });
    for (const input of [v2({ eventUuid: C }), dependent(C, A), dependent(C, REMOTE)]) {
      await expect(q.enqueue(input)).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
    }
    expect((await q.enqueue(dependent(C, B))).command).toEqual(dependent(C, B));
    expect((await q.enqueue(v2())).seq).toBe(1); // same-ID retry precedes guards
  });
  it.each(['pending', 'in_flight', 'blocked'])('rejects v1 blind-null behind nonterminal v2 (%s) and direct v2 behind pending v1', async status => {
    const old = queue(1), modern = queue(); await old.enqueue(v1());
    await expect(modern.enqueue(v2({ eventUuid: B }))).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
    await modern.enqueue(dependent()); await patchRow(B, { status });
    await expect(old.enqueue(v1({ eventUuid: C, expectedUpdatedAt: null }))).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
  });
  it.each([1, 2])('allows pending cross-source predecessor protocol %s only with applyLinks true', async protocol => {
    const parent = queue(protocol), q = queue();
    await parent.enqueue(protocol === 1 ? v1({ applyLinks: false }) : v2({ applyLinks: false }));
    const child = dependent(B, A, { source: 'event', sourceId: OTHER });
    await expect(q.enqueue(child)).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
    // A distinct same-source child remains plausible with links disabled.
    expect((await q.enqueue(dependent())).command).toEqual(dependent());
  });
  it.each([1, 2])('allows plausible pending cross-source links and validated ACK under protocol %s', async protocol => {
    const parent = queue(protocol), q = queue(); const first = protocol === 1 ? v1() : v2();
    await parent.enqueue(first);
    const child = dependent(B, A, { source: 'event', sourceId: OTHER });
    expect((await q.enqueue(child)).command).toEqual(child);
    const data = receipt(first, protocol);
    data.events.push({ id: OTHER, done: true, status: 'done', updated_at: ADVANCED, completion_event_uuid: A });
    fetcher.mockResolvedValueOnce(response(data)); await q.replayNext();
    await q.replayNext();
    // With no unresolved same-source row, the validated acknowledged link remains usable.
    await q.enqueue(dependent(C, A, { source: 'event', sourceId: OTHER }));
  });
  it.each([1, 2])('rejects ACK missing correct target kind/ID or invalid own receipt (%s)', async protocol => {
    const parent = queue(protocol), q = queue(); const first = protocol === 1 ? v1() : v2();
    await parent.enqueue(first); await parent.replayNext();
    await expect(q.enqueue(dependent(B, A, { source: 'event', sourceId: SOURCE })))
      .rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
    await expect(q.enqueue(dependent(B, A, { sourceId: OTHER })))
      .rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
    await patchRow(A, { receipt: JSON.stringify({ ...receipt(first, protocol), version: protocol === 1 ? 2 : 1 }) });
    await expect(q.enqueue(dependent())).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
  });
  it('accepts unknown remote predecessor despite stale local ACK and accepts a valid local ACK', async () => {
    const q = queue(); await q.enqueue(v2()); await q.replayNext();
    expect((await q.enqueue(dependent(B, REMOTE))).command).toEqual(dependent(B, REMOTE));
    await q.replayNext();
    expect((await q.enqueue(dependent(C, A))).command).toEqual(dependent(C, A));
  });
  it.each(['goal', 'event'])('rejects future-UUID cycles/deadlocks including cross-source %s', async source => {
    const q = queue(); await q.enqueue(dependent(A, B));
    const incoming = dependent(B, A, { source, sourceId: source === 'goal' ? SOURCE : OTHER });
    await expect(q.enqueue(incoming)).rejects.toMatchObject({ code: 'FORWARD_DEPENDENCY' });
    await expect(q.enqueue(v2({ eventUuid: B, sourceId: OTHER }))).rejects.toMatchObject({ code: 'FORWARD_DEPENDENCY' });
    await expect(queue(1).enqueue(v1({ eventUuid: B, sourceId: OTHER }))).rejects.toMatchObject({ code: 'FORWARD_DEPENDENCY' });
    expect((await q.enqueue(dependent(A, B))).seq).toBe(1);
    expect(await q.list()).toHaveLength(1);
  });
  it('409 conflict tombstone blocks descendants without POST; explicit dismiss/retry recurses', async () => {
    const q = queue(); const inputs = [v2(), dependent(), dependent(C, B)];
    for (const input of inputs) await q.enqueue(input);
    const immutable = await bodies(); fetcher.mockResolvedValueOnce(rejected());
    await q.replayNext(); await q.dismissBlocked(A);
    // A conflicting UUID could already exist on the server; local dismissal still forbids dispatch.
    for (const id of [B, C]) {
      expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'PREDECESSOR_DISMISSED', serverCode: null });
      expect(await q.read(id)).toMatchObject({ status: 'blocked', attempts: 0, receipt: null });
      expect((await q.retryBlocked(id)).lastError).toBe('PREDECESSOR_DISMISSED');
      expect((await q.replayNext()).reason).toBe('PREDECESSOR_DISMISSED');
      const tombstone = await q.dismissBlocked(id);
      expect(tombstone.status).toBe('dismissed');
      expect(await q.enqueue(inputs.find(input => input.eventUuid === id))).toEqual(tombstone);
    }
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await bodies()).toEqual(immutable);
    expect((await q.replayNext()).state).toBe('idle');
    await expect(q.enqueue(dependent(REMOTE, C))).rejects.toMatchObject({ code: 'DEPENDENT_PRECONDITION' });
  });
  it('never makes an already-attempted descendant safely dismissible', async () => {
    const q = queue(); await q.enqueue(v2()); await q.enqueue(dependent());
    fetcher.mockResolvedValueOnce(rejected()); await q.replayNext(); await q.dismissBlocked(A);
    // Recovery fixture: prior ambiguous claim/write; FIFO cannot prove that attempt was unsent.
    await patchRow(B, { attempts: 1 });
    const immutable = await bodies();
    expect((await q.replayNext()).reason).toBe('DEPENDENCY_UNCERTAIN');
    await expect(q.dismissBlocked(B)).rejects.toMatchObject({ code: 'NOT_DISMISSIBLE' });
    expect((await q.retryBlocked(B)).lastError).toBe('DEPENDENCY_UNCERTAIN');
    expect((await q.replayNext()).reason).toBe('DEPENDENCY_UNCERTAIN');
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await bodies()).toEqual(immutable);
  });
  it.each([null, undefined, 0, 3, '1', false])('persisted invalid protocol %j blocks without POST or v1 fallback', async protocolVersion => {
    const q = queue(1); await q.enqueue(v1()); await patchRow(A, row => { row.protocolVersion = protocolVersion; });
    expect((await q.read(A)).protocolVersion).toBe(protocolVersion);
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'UNSUPPORTED_PROTOCOL', serverCode: null });
    await expect(q.dismissBlocked(A)).rejects.toMatchObject({ code: 'NOT_DISMISSIBLE' });
    await expect(q.enqueue(v1())).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await q.retryBlocked(A); await q.replayNext();
    expect(fetcher).not.toHaveBeenCalled(); expect((await q.read(A)).attempts).toBe(0);
  });
  it.each(['PREDECESSOR_UNKNOWN', 'PREDECESSOR_MISMATCH'])('retains exact server code %s', async code => {
    const q = queue(); await q.enqueue(dependent(A, REMOTE)); fetcher.mockResolvedValueOnce(rejected(code));
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'HTTP_409', serverCode: code });
    expect((await q.read(A)).serverCode).toBe(code);
    expect((await q.dismissBlocked(A)).serverCode).toBe(code);
  });
  it('serializes competing tabs so only one sibling can reference the latest pending source', async () => {
    const left = queue(), right = queue(); await left.enqueue(v2());
    const results = await Promise.allSettled([left.enqueue(dependent(B)), right.enqueue(dependent(C))]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected').reason.code).toBe('DEPENDENT_PRECONDITION');
    expect(await left.list()).toHaveLength(2);
  });
  it('serializes a remote-predecessor admission racing its incoming UUID', async () => {
    const left = queue(), right = queue();
    const results = await Promise.allSettled([left.enqueue(dependent(A, B)),
      right.enqueue(dependent(B, A, { source: 'event', sourceId: OTHER }))]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected').reason.code).toBe('FORWARD_DEPENDENCY');
    expect(await left.list()).toHaveLength(1);
  });
  it('returns existing UUID/body even when a later row references that UUID', async () => {
    const q = queue(); const first = await q.enqueue(v2()); await q.enqueue(dependent());
    expect(await q.enqueue(v2())).toEqual(first);
    await expect(q.enqueue(v2({ done: false }))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('does not reserve remote UUIDs from terminal history', async () => {
    const q = queue(); await q.enqueue(dependent(A, B)); await q.replayNext();
    expect((await q.enqueue(v2({ eventUuid: B }))).status).toBe('pending');
  });
  it('reclaims an expired ambiguous dependency under a new fence, without POST', async () => {
    const q = queue(); await q.enqueue(v2()); await q.enqueue(dependent());
    fetcher.mockResolvedValueOnce(rejected()); await q.replayNext(); await q.dismissBlocked(A);
    await patchRow(B, { status: 'in_flight', owner: 'expired-peer', fence: 7,
      attempts: 1, leaseUntil: Date.now() - 1 });
    expect((await q.replayNext()).reason).toBe('DEPENDENCY_UNCERTAIN');
    expect(await stored(table => table.where('eventUuid').equals(B).first()))
      .toMatchObject({ status: 'blocked', fence: 8, owner: null, attempts: 1, receipt: null });
    await expect(q.dismissBlocked(B)).rejects.toMatchObject({ code: 'NOT_DISMISSIBLE' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('preserves a live peer claim before checking its dismissed predecessor', async () => {
    const q = queue(); await q.enqueue(v2()); await q.enqueue(dependent());
    fetcher.mockResolvedValueOnce(rejected()); await q.replayNext(); await q.dismissBlocked(A);
    await patchRow(B, { status: 'in_flight', owner: 'live-peer', fence: 7,
      attempts: 1, leaseUntil: Date.now() + 20_000 });
    expect(await q.replayNext()).toEqual({ state: 'busy' });
    expect(await stored(table => table.where('eventUuid').equals(B).first()))
      .toMatchObject({ status: 'in_flight', fence: 7, owner: 'live-peer' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('suppresses a v2 receipt after account switch and replays the exact body under the approved account', async () => {
    let active = PRINCIPAL;
    const q = queue(2, { getActivePrincipal: () => active }); await q.enqueue(v2());
    fetcher.mockImplementationOnce(async (_url, init) => {
      active = OTHER; return response(receipt(JSON.parse(init.body), 2));
    });
    expect(await q.replayNext()).toEqual({ state: 'paused', reason: 'PRINCIPAL_MISMATCH' });
    active = PRINCIPAL;
    expect(await q.read(A)).toMatchObject({ status: 'pending', receipt: null });
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('slow v2 auth/response may acknowledge an unreclaimed expired lease', async () => {
    let now = 1_000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const q = queue(2, { getAuthenticatedUser: async () => { now += 9_000; return { id: PRINCIPAL }; } });
    fetcher.mockImplementationOnce(async (_url, init) => {
      now += 9_000; return response(receipt(JSON.parse(init.body), 2));
    });
    await q.enqueue(v2()); expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher).toHaveBeenCalledTimes(1); expect((await q.read(A)).attempts).toBe(1);
  });
  it.each(['protocol', 'predecessor', 'resolved-microsecond', 'source-microsecond', 'fraction-overflow'])
  ('blocks invalid v2 receipt %s without safe dismissal', async fault => {
    const q = queue(); const input = fault === 'predecessor' ? dependent(A, REMOTE) : v2();
    await q.enqueue(input); const data = receipt(input, 2);
    if (fault === 'protocol') data.version = 1;
    if (fault === 'predecessor') data.predecessor_uuid = B;
    if (fault === 'resolved-microsecond') data.resolved_expected_updated_at = ADVANCED;
    if (fault === 'source-microsecond') data.goals[0].updated_at = STAMP;
    if (fault === 'fraction-overflow') data.resolved_expected_updated_at = STAMP.replace('123456', '1234567');
    fetcher.mockResolvedValueOnce(response(data));
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT', serverCode: null });
    await expect(q.dismissBlocked(A)).rejects.toMatchObject({ code: 'NOT_DISMISSIBLE' });
    await q.retryBlocked(A); expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('accepts microsecond advancement and equivalent offset without rewriting frozen receipt', async () => {
    const q = queue(); await q.enqueue(v2()); const data = receipt(v2(), 2);
    data.resolved_expected_updated_at = '2026-09-14T02:02:03.123456+01:00';
    fetcher.mockResolvedValueOnce(response(Object.freeze(data)));
    expect((await q.replayNext()).receipt).toEqual(data);
    expect((await q.read(A)).receipt).toEqual(data);
  });
});
