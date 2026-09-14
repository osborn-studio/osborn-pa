import { describe, expect, it, vi } from 'vitest';
import { CompletionV2ContractError, validateCompletionV2Command, validateCompletionV2Receipt } from '../lib/life/completion-v2-contract.js';

const SOURCE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EVENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PREVIOUS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BEFORE = '2026-09-13T20:34:56.123456+08:00';
const AFTER = '2026-09-13T12:34:56.123457Z';
const command = (extra = {}) => ({ source: 'goal', sourceId: SOURCE, done: true, eventUuid: EVENT,
  expectedUpdatedAt: BEFORE, predecessorUuid: null, ...extra });
function receipt(input = command()) {
  const row = { id: input.sourceId, done: input.done, status: input.done ? 'done' : 'scheduled',
    updated_at: AFTER, completion_event_uuid: input.eventUuid };
  return { version: 2, event_uuid: input.eventUuid, source: input.source, source_id: input.sourceId,
    done: input.done, apply_links: input.applyLinks ?? true, predecessor_uuid: input.predecessorUuid,
    resolved_expected_updated_at: '2026-09-13T12:34:56.123456Z',
    goals: input.source === 'goal' ? [{ ...row, status: input.done ? 'done' : 'blocked',
      done_at: input.done ? AFTER : null, previous_work_status: 'legacy-custom', reopened_from: 'legacy_done_unknown' }] : [],
    events: input.source === 'event' ? [row] : [] };
}
function invalid(input) {
  expect(() => validateCompletionV2Command(input)).toThrow(CompletionV2ContractError);
  try { validateCompletionV2Command(input); } catch (error) {
    expect(error).toMatchObject({ code: 'INVALID_COMMAND', status: 400, message: 'Invalid completion command.' });
  }
}
function badReceipt(data, input = command()) {
  expect(() => validateCompletionV2Receipt(data, input)).toThrow(CompletionV2ContractError);
  try { validateCompletionV2Receipt(data, input); } catch (error) {
    expect(error).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, message: 'Completion command failed.' });
  }
}

describe('portable v2 request contract', () => {
  it('normalizes UUIDs, defaults links, preserves the exact timestamp and frozen input', () => {
    const input = Object.freeze(command({ sourceId: SOURCE.toUpperCase(), eventUuid: EVENT.toUpperCase() }));
    expect(validateCompletionV2Command(input)).toEqual({ ...command(), applyLinks: true });
    expect(input.sourceId).toBe(SOURCE.toUpperCase());
  });
  it('normalizes an explicit predecessor and preserves false booleans', () => {
    expect(validateCompletionV2Command(command({ expectedUpdatedAt: null, predecessorUuid: PREVIOUS.toUpperCase(), done: false, applyLinks: false })))
      .toEqual(command({ expectedUpdatedAt: null, predecessorUuid: PREVIOUS, done: false, applyLinks: false }));
  });
  it.each(['source', 'sourceId', 'done', 'eventUuid', 'expectedUpdatedAt', 'predecessorUuid'])('requires own %s', key => {
    const input = command(); delete input[key]; invalid(input);
  });
  it.each([null, [], 'secret', 42, {}, Object.create(null),
    command({ userId: PREVIOUS }), command({ extra: 'secret' }), command({ source: 'task' }),
    command({ sourceId: 'bad' }), command({ eventUuid: null }), command({ done: 1 }), command({ done: 'true' }),
    command({ applyLinks: null }), command({ applyLinks: undefined }), command({ applyLinks: 'false' }),
    command({ expectedUpdatedAt: null }), command({ expectedUpdatedAt: undefined }),
    command({ predecessorUuid: PREVIOUS }), command({ predecessorUuid: undefined }),
    command({ expectedUpdatedAt: null, predecessorUuid: EVENT.toUpperCase() }),
    command({ expectedUpdatedAt: null, predecessorUuid: 'bad' }),
  ])('rejects invalid request %# with a safe typed error', invalid);
  it('rejects prototypes, accessors, hidden keys and symbols without invoking getters', () => {
    const get = vi.fn(() => { throw new Error('secret'); });
    const accessor = Object.defineProperty(command(), 'done', { get });
    const inherited = Object.assign(Object.create({ userId: 'secret' }), command());
    const hidden = Object.defineProperty(command(), 'secret', { value: true });
    const hiddenRequired = Object.defineProperty(command(), 'done', { value: true, enumerable: false });
    for (const input of [accessor, inherited, hidden, hiddenRequired, { ...command(), [Symbol('secret')]: 1 },
      JSON.parse(JSON.stringify(command()).replace('"source":', '"__proto__":{},"source":'))]) invalid(input);
    expect(get).not.toHaveBeenCalled();
  });
  it('sanitizes hostile reflection failures', () => {
    invalid(new Proxy({}, { getPrototypeOf() { throw new Error('secret'); } }));
  });
  it.each(['2024-02-29T23:59:59.1-08:00', '2000-02-29T00:00:00.000001Z',
    '2026-01-01T00:00:00Z', '0001-01-01T00:00:00.123456+00:00'])('accepts valid calendar token %s unchanged', token => {
    expect(validateCompletionV2Command(command({ expectedUpdatedAt: token })).expectedUpdatedAt).toBe(token);
  });
  it.each(['infinity', '-infinity', '2026-02-29T00:00:00Z', '1900-02-29T00:00:00Z',
    '2026-04-31T00:00:00Z', '2026-00-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-00T00:00:00Z',
    '0000-01-01T00:00:00Z', '2026-01-01', '2026-01-01T00:00:00', '2026-01-01T24:00:00Z',
    '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z', '2026-01-01T00:00:00.Z',
    '2026-01-01T00:00:00.1234567Z', '2026-01-01T00:00:00+24:00', '2026-01-01T00:00:00+08:60',
    '2026-01-01T00:00:00Z\n', new Date(), 123])('rejects invalid timestamp %#', expectedUpdatedAt => invalid(command({ expectedUpdatedAt })));
});

describe('portable v2 receipt contract', () => {
  it('returns the original deeply frozen snapshot and preserves legacy goal fields', () => {
    const data = receipt(command({ done: false }));
    Object.freeze(data.goals[0]); Object.freeze(data.goals); Object.freeze(data.events); Object.freeze(data);
    expect(validateCompletionV2Receipt(data, command({ done: false }))).toBe(data);
  });
  it('accepts direct preconditions with offset equality and a one-microsecond source advance', () => {
    const data = receipt(); expect(validateCompletionV2Receipt(data, command())).toBe(data);
  });
  it.each([
    ['1970-01-01T00:00:00.000001Z', '1969-12-31T19:00:00.000001-05:00', '1970-01-01T00:00:00.000002Z'],
    ['1969-12-31T23:59:59.999999Z', '1970-01-01T05:29:59.999999+05:30', '1970-01-01T00:00:00Z'],
    ['0099-12-31T23:59:59.1Z', '0100-01-01T00:59:59.100000+01:00', '0099-12-31T23:59:59.100001Z'],
  ])('compares exact epoch microseconds across boundaries %#', (expectedUpdatedAt, resolved, next) => {
    const input = command({ expectedUpdatedAt }); const data = receipt(input);
    data.resolved_expected_updated_at = resolved; data.goals[0].updated_at = next;
    expect(validateCompletionV2Receipt(data, input)).toBe(data);
  });
  it('does not invent historical verification for a predecessor receipt', () => {
    const input = command({ expectedUpdatedAt: null, predecessorUuid: PREVIOUS }); const data = receipt(input);
    data.resolved_expected_updated_at = '1999-01-01T00:00:00.000001Z';
    expect(validateCompletionV2Receipt(data, input)).toBe(data);
    data.predecessor_uuid = SOURCE; badReceipt(data, input);
    data.predecessor_uuid = PREVIOUS;
    data.resolved_expected_updated_at = null; badReceipt(data, input);
  });
  it('does not compare unrelated linked row versions against the source precondition', () => {
    const data = receipt(); data.events.push({ id: PREVIOUS, done: true, status: 'done',
      updated_at: '1999-01-01T00:00:00Z', completion_event_uuid: EVENT });
    expect(validateCompletionV2Receipt(data, command())).toBe(data);
  });
  it.each(['goal', 'event'])('requires only the source and no opposite rows when links are off: %s', source => {
    const input = command({ source, done: false, applyLinks: false }); const data = receipt(input);
    expect(validateCompletionV2Receipt(data, input)).toBe(data);
    const rows = source === 'goal' ? data.goals : data.events;
    rows.push({ ...rows[0], id: PREVIOUS }); badReceipt(data, input); rows.pop();
    if (source === 'goal') data.events.push(receipt(command({ source: 'event', done: false })).events[0]);
    else data.goals.push(receipt(command({ done: false })).goals[0]);
    badReceipt(data, input);
  });
  it.each(Object.keys(receipt()))('requires header %s', key => {
    const data = receipt(); delete data[key]; badReceipt(data);
  });
  it.each(Object.keys(receipt().goals[0]))('requires goal field %s', key => {
    const data = receipt(); delete data.goals[0][key]; badReceipt(data);
  });
  it.each(Object.keys(receipt(command({ source: 'event' })).events[0]))('requires event field %s', key => {
    const input = command({ source: 'event' }); const data = receipt(input); delete data.events[0][key]; badReceipt(data, input);
  });
  it.each([null, [], {}, 'secret'])('rejects a non-receipt %#', data => badReceipt(data));
  it.each([{ version: 1 }, { event_uuid: PREVIOUS }, { source: 'event' }, { source_id: PREVIOUS },
    { done: false }, { apply_links: false }, { predecessor_uuid: PREVIOUS }, { secret: true },
    { resolved_expected_updated_at: '2026-09-13T12:34:56.123455Z' },
    { resolved_expected_updated_at: '2026-09-13T12:34:56.123457Z' }, { goals: [] }, { events: [null] },
  ])('rejects malformed/mismatched receipt %#', patch => badReceipt({ ...receipt(), ...patch }));
  it.each([{ done: false }, { status: 1 }, { id: 'bad' }, { completion_event_uuid: PREVIOUS },
    { updated_at: BEFORE }, { updated_at: '2026-09-13T12:34:56.123455Z' }, { updated_at: new Date() },
    { done_at: 'secret' }, { previous_work_status: {} }, { reopened_from: false }, { title: 'secret' },
  ])('rejects malformed goal %#', patch => {
    const data = receipt(); Object.assign(data.goals[0], patch); badReceipt(data);
  });
  it.each([true, false])('enforces event status for done=%s, including linked events', done => {
    const input = command({ source: 'event', done }); const data = receipt(input);
    data.events[0].status = done ? 'scheduled' : 'done'; badReceipt(data, input);
    const linked = receipt(command({ done })); linked.events = data.events; badReceipt(linked, command({ done }));
  });
  it.each([{ done: false }, { completion_event_uuid: PREVIOUS }, { status: null },
    { id: null }, { updated_at: '2026-02-30T00:00:00Z' }, { done_at: null },
  ])('validates every linked event field %#', patch => {
    const data = receipt();
    data.events = [{ ...receipt(command({ source: 'event' })).events[0], ...patch }];
    badReceipt(data);
  });
  it.each(['goals', 'events'])('rejects duplicate IDs case-insensitively in %s', kind => {
    const input = command({ source: kind === 'goals' ? 'goal' : 'event' }); const data = receipt(input);
    data[kind].push({ ...data[kind][0], id: SOURCE.toUpperCase() }); badReceipt(data, input);
  });
  it('rejects getters, sparse arrays, non-data elements, extra array fields and custom prototypes', () => {
    const getter = vi.fn(() => { throw new Error('secret'); });
    const cases = [data => Object.defineProperty(data, 'done', { get: getter }),
      data => Object.defineProperty(data.goals[0], 'status', { get: getter }),
      data => Object.defineProperty(data.goals, '0', { get: getter }),
      data => { data.events = Array(1); }, data => { data.goals.extra = true; },
      data => { Object.setPrototypeOf(data.goals[0], { secret: true }); },
      data => { data.goals[0][Symbol('secret')] = true; }];
    for (const mutate of cases) { const data = receipt(); mutate(data); badReceipt(data); }
    expect(getter).not.toHaveBeenCalled();
  });
});


describe('PostgreSQL displacement boundary', () => {
  it.each(['+15:59', '-15:59'])('accepts supported offset %s', offset => {
    const input = command({ expectedUpdatedAt: '2026-09-14T00:00:00.123456' + offset });
    expect(validateCompletionV2Command(input).expectedUpdatedAt).toBe(input.expectedUpdatedAt);
  });
  it.each(['+16:00', '-16:00', '+23:59', '-23:59'])('rejects unsupported offset %s before persistence/RPC', offset => {
    invalid(command({ expectedUpdatedAt: '2026-09-14T00:00:00.123456' + offset }));
    const data = receipt(); data.resolved_expected_updated_at = '2026-09-14T00:00:00.123456' + offset;
    badReceipt(data);
  });
});
