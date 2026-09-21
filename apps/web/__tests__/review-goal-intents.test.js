import { beforeEach, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createGoalIntentStore, validateGoalReceipt } from '../lib/review/goal-intents.js';
let db, store;
const payload = { review_id: 'review', knowledge_id: 'saved', intent_uuid: 'intent', goal: { text: 'Original' }, pin: { revision_id: 'revision' } };
beforeEach(() => { db = new IDBFactory(); store = createGoalIntentStore({ indexedDB: db, origin: 'https://pa.test' }); });
it('commits exact payload before reserve resolves, and isolates origin/account', async () => {
  await store.reserve('A', payload, { title: 'Source' });
  expect((await store.list('A'))[0].payload).toEqual(payload);
  expect(await store.list('B')).toEqual([]);
  expect(await createGoalIntentStore({ indexedDB: db, origin: 'https://other.test' }).list('A')).toEqual([]);
});
it('atomically reserves one review across competing store connections', async () => {
  const other = createGoalIntentStore({ indexedDB: db, origin: 'https://pa.test' });
  const results = await Promise.all([store.reserve('A', payload, {}), other.reserve('A', { ...payload, intent_uuid: 'other' }, {})]);
  expect(results.filter(result => result.added)).toHaveLength(1);
  expect(results[0].record.payload).toEqual(results[1].record.payload);
  expect(await store.list('A')).toHaveLength(1);
});
it('retains pending evidence when acknowledgment aborts and retains it with successful receipt', async () => {
  const { record } = await store.reserve('A', payload, {});
  await expect(store.acknowledge('A', { ...record, payload: { ...payload, intent_uuid: 'wrong' } }, {})).rejects.toThrow();
  expect((await store.list('A'))[0].state).toBe('pending');
  await store.acknowledge('A', record, { goal: { id: 'goal' } });
  const saved = (await store.list('A'))[0];
  expect(saved.state).toBe('confirmed'); expect(saved.payload).toEqual(payload); expect(saved.receipt.goal.id).toBe('goal');
});
it('unavailable storage rejects without an in-memory fallback', async () => {
  await expect(createGoalIntentStore({ indexedDB: null, origin: 'https://pa.test' }).reserve('A', payload, {})).rejects.toThrow();
});
it('receipt requires intent, owner, source and target identity', () => {
  const receipt = { ok: true, intent_uuid: 'intent', goal: { id: 'goal' }, link: { user_id: 'A', knowledge_id: 'saved', target_type: 'goal', target_id: 'goal', decision_snapshot: { intent_uuid: 'intent' } } };
  expect(validateGoalReceipt(receipt, { payload }, 'A')).toEqual(receipt);
  for (const bad of [{ ...receipt, intent_uuid: 'other' }, { ...receipt, link: { ...receipt.link, user_id: 'B' } }, { ...receipt, link: { ...receipt.link, target_id: 'wrong' } }])
    expect(() => validateGoalReceipt(bad, { payload }, 'A')).toThrow('RESPONSE_IDENTITY_MISMATCH');
});

it('archive and competing fresh reserves retain all history atomically and reject old drafts', async () => {
  const initial = (await store.reserve('A', payload, { title: 'Original source' })).record;
  const failed = await store.recordFailure('A', initial, 'GOAL_SOURCE_STALE');
  const archived = await store.archive('A', failed);
  expect(archived.payload).toEqual(payload); expect(archived.source).toEqual(initial.source);
  expect((await store.reserve('A', { ...payload, intent_uuid: 'unaware-old-tab' }, {})).added).toBe(false);
  const other = createGoalIntentStore({ indexedDB: db, origin: 'https://pa.test' });
  const attempts = await Promise.all([
    store.reserve('A', { ...payload, intent_uuid: 'new-A' }, {}, payload.intent_uuid),
    other.reserve('A', { ...payload, intent_uuid: 'new-B' }, {}, payload.intent_uuid),
  ]);
  expect(attempts.filter(r => r.added)).toHaveLength(1);
  expect(attempts[0].record.payload).toEqual(attempts[1].record.payload);
  expect(attempts[0].record.history).toEqual([archived]);
  await expect(store.archive('A', failed)).rejects.toThrow();
  await expect(store.acknowledge('A', initial, {})).rejects.toThrow();
  const current = await store.get('A', payload.review_id);
  await store.recordFailure('A', current, 'GOAL_QUOTE_MISMATCH');
  const second = await store.archive('A', current);
  const fresh = await store.reserve('A', { ...payload, intent_uuid: 'third' }, {}, current.payload.intent_uuid);
  expect(fresh.record.history).toHaveLength(2); expect(fresh.record.history[0]).toEqual(archived);
  expect(fresh.record.history[1].payload).toEqual(second.payload);
});
it.each(['GOAL_SOURCE_REQUIRED', 'GOAL_NOT_FOUND', 'GOAL_MAPPING_CONFLICT', 'GOAL_REVIEW_RESOLVED', 'IDEMPOTENCY_CONFLICT', 'UNKNOWN'])('archive rejects ambiguous %s failures', async code => {
  const initial = (await store.reserve('A', payload, {})).record;
  await store.recordFailure('A', initial, code);
  await expect(store.archive('A', initial)).rejects.toThrow();
  expect((await store.get('A', payload.review_id)).state).toBe('pending');
});
it('archive rejects confirmed records even with historical safe failure', async () => {
  const initial = (await store.reserve('A', payload, {})).record;
  await store.recordFailure('A', initial, 'GOAL_SOURCE_STALE');
  await store.acknowledge('A', initial, {});
  await expect(store.archive('A', initial)).rejects.toThrow();
});
it('aborted archive preserves pending evidence and aborted replacement preserves archived evidence', async () => {
  const initial = (await store.reserve('A', payload, {})).record;
  await store.recordFailure('A', initial, 'GOAL_SOURCE_STALE');
  const { IDBObjectStore } = await import('fake-indexeddb');
  const original = IDBObjectStore.prototype.put;
  const abortPut = function (value) { const request = original.call(this, value); this.transaction.abort(); return request; };
  IDBObjectStore.prototype.put = abortPut;
  try { await expect(store.archive('A', initial)).rejects.toThrow(); }
  finally { IDBObjectStore.prototype.put = original; }
  expect((await store.get('A', payload.review_id)).state).toBe('pending');
  const archived = await store.archive('A', initial);
  IDBObjectStore.prototype.put = abortPut;
  try { await expect(store.reserve('A', { ...payload, intent_uuid: 'fresh' }, {}, payload.intent_uuid)).rejects.toThrow(); }
  finally { IDBObjectStore.prototype.put = original; }
  expect(await store.get('A', payload.review_id)).toEqual(archived);
});
