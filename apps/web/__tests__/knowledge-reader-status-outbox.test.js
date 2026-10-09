import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDb, _resetDbSingletonForTests } from '../lib/local/db.js';
import { dbName, setScope, _resetScopeForTests } from '../lib/local/scope.js';
import { enqueue, replay, retry, discard, canDiscard, canRetry, gcSynced, listPending, listDead } from '../lib/local/outbox.js';
import { knowledgeReaderMutation, createReaderEventUuid } from '../lib/local/knowledge-reader-status.js';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const intent = (status, item = id) => knowledgeReaderMutation(item, status, { 'Content-Type': 'application/json' });
const parsed = row => typeof row.request.body === 'string' ? JSON.parse(row.request.body) : row.request.body;
const ok = () => ({ ok: true, status: 200 });
const USER = '11111111-1111-4111-8111-111111111111', DB_NAME = dbName(USER); // per-user queue (§3.7)
beforeEach(async () => { _resetDbSingletonForTests(); _resetScopeForTests(); setScope({ userId: USER, verified: true }); await Dexie.delete(DB_NAME); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); getDb()?.close(); _resetDbSingletonForTests(); await Dexie.delete(DB_NAME); });
async function legacy(status = 'pending', extra = {}) {
  const entry = intent('read'); delete entry.request.body.event_uuid;
  return getDb().table('outbox').add({ ...entry, dedupe_key: `knowledge:patch:${id}:read`, attempts: 0, status, ...extra });
}
it.each(['read', 'unread', 'star', 'unstar', 'archive', 'unarchive'])('persists a UUID for %s, unchanged through retries/reload', async status => {
  const entry = intent(status), uuid = entry.request.body.event_uuid;
  expect(uuid).toMatch(/^[0-9a-f-]{36}$/); await enqueue(entry);
  const sent = [];
  const fetcher = vi.fn(async (_, init) => { sent.push(JSON.parse(init.body)); return { ok: false, status: 503 }; });
  await replay({ fetcher }); getDb().close(); _resetDbSingletonForTests();
  await replay({ fetcher, ignoreBackoff: true });
  expect(sent.map(b => b.event_uuid)).toEqual([uuid, uuid]);
});
it.each(['pending', 'in_flight', 'dead'])('durably upgrades old %s body before fetch and preserves UUID on manual retry', async state => {
  const seq = await legacy(state, state === 'dead' ? { attempts: 3 } : {});
  if (state === 'dead') await retry(seq);
  let uuid;
  const fetcher = vi.fn(async (_, init) => {
    const persisted = await getDb().table('outbox').get(seq);
    expect(persisted.request.body).toBe(init.body); expect(persisted.knowledge_attempted).toBe(true);
    uuid = JSON.parse(init.body).event_uuid; expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
    return { ok: false, status: 503 };
  });
  await replay({ fetcher }); const first = uuid;
  getDb().close(); _resetDbSingletonForTests(); await retry(seq); await replay({ fetcher });
  expect(uuid).toBe(first);
});
it('does not send when swallowed persistence failure prevents upgrade', async () => {
  const seq = await legacy(); const db = getDb();
  const hook = () => { throw new Error('synthetic quota failure'); };
  db.table('outbox').hook('updating', hook);
  const fetcher = vi.fn(ok); await replay({ fetcher });
  db.table('outbox').hook('updating').unsubscribe(hook);
  expect(fetcher).not.toHaveBeenCalled(); expect(parsed(await db.table('outbox').get(seq)).event_uuid).toBeUndefined();
  await replay({ fetcher }); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('coalesces only unattempted tail intents with a new UUID, including the archive bucket', async () => {
  const a = intent('archive'), b = intent('unarchive');
  expect(a.dedupeBucket).toBe('archive'); expect(b.dedupeBucket).toBe('archive');
  const seq = await enqueue(a); expect(await enqueue(b)).toBe(seq);
  expect(parsed((await listPending())[0])).toEqual(b.request.body);
  expect(a.request.body.event_uuid).not.toBe(b.request.body.event_uuid);
  await enqueue(intent('read')); await enqueue(intent('archive'));
  expect(await listPending()).toHaveLength(3); // do not pull archive ahead of read
});
it('failed response then opposite intent retries old receipt first and never changes its body', async () => {
  const first = intent('read'); await enqueue(first);
  const receipts = new Map(); let serverStatus, loseResponse = true;
  const fetcher = vi.fn(async (_, init) => {
    const b = JSON.parse(init.body);
    if (!receipts.has(b.event_uuid)) { serverStatus = b.status; receipts.set(b.event_uuid, b.status); }
    if (loseResponse) { loseResponse = false; throw new Error('response lost after commit'); }
    return ok();
  });
  await replay({ fetcher }); const second = intent('unread'); await enqueue(second);
  expect(await listPending()).toHaveLength(2);
  await replay({ fetcher, ignoreBackoff: true }); expect(serverStatus).toBe('unread');
  expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).event_uuid)).toEqual([
    first.request.body.event_uuid, first.request.body.event_uuid, second.request.body.event_uuid,
  ]);
  // Synthetic receipt model; the disposable PG test verifies the real RPC too.
  await fetcher('', { body: JSON.stringify(first.request.body) }); expect(serverStatus).toBe('unread');
});
it('blocks same-item successors behind backoff, dead, retried, or discarded ambiguous requests', async () => {
  const seq = await enqueue(intent('read'));
  const fail = vi.fn(async () => ({ ok: false, status: 503 }));
  await replay({ fetcher: fail }); await enqueue(intent('unread')); await enqueue(intent('star', 'another'));
  const success = vi.fn(ok); await replay({ fetcher: success });
  expect(success.mock.calls.map(([, init]) => JSON.parse(init.body).id)).toEqual(['another']);
  await replay({ fetcher: fail, ignoreBackoff: true }); await replay({ fetcher: fail, ignoreBackoff: true });
  expect(await listDead()).toHaveLength(1); await discard(seq);
  await replay({ fetcher: success, ignoreBackoff: true }); expect(success).toHaveBeenCalledTimes(1);
  await retry(seq); const newer = await enqueue(intent('read')); expect(newer).not.toBe(seq);
  await replay({ fetcher: success, ignoreBackoff: true }); expect(await listPending()).toHaveLength(0);
});
it('keeps newer intent separate while the first request is in flight', async () => {
  const first = intent('archive'); const seq = await enqueue(first);
  let release, started; const start = new Promise(r => { started = r; });
  const run = replay({ fetcher: async () => { started(); await new Promise(r => { release = r; }); return ok(); } });
  await start; expect(await enqueue(intent('unarchive'))).not.toBe(seq); release(); await run;
  const fetcher = vi.fn(ok); await replay({ fetcher });
  expect(JSON.parse(fetcher.mock.calls[0][1].body).status).toBe('unarchive');
});
it('blocks successors if storing a successful response fails', async () => {
  const seq = await enqueue(intent('read')); await enqueue(intent('star'));
  const db = getDb(); const hook = changes => { if (changes.status === 'synced') throw new Error('synthetic persistence failure'); };
  db.table('outbox').hook('updating', hook);
  const fetcher = vi.fn(ok); await replay({ fetcher });
  db.table('outbox').hook('updating').unsubscribe(hook);
  expect(fetcher).toHaveBeenCalledTimes(1); expect((await db.table('outbox').get(seq)).status).toBe('in_flight');
  await replay({ fetcher, ignoreBackoff: true }); expect(fetcher).toHaveBeenCalledTimes(3);
});

it('dead-letters a definitive rejection immediately and permits discard', async () => {
  const seq=await enqueue(intent('star'));
  expect(canDiscard((await listPending())[0])).toBe(true);
  const fetcher=vi.fn(async()=>({ok:false,status:409,json:async()=>({error:'LEGACY_READER_DRIFT'})}));
  await replay({fetcher});const [row]=await listDead();
  expect(row.seq).toBe(seq);expect(row.last_error).toBe('LEGACY_READER_DRIFT');expect(canDiscard(row)).toBe(true);
  expect(row.knowledge_rejected).toBe(true);
  await replay({fetcher,ignoreBackoff:true});expect(fetcher).toHaveBeenCalledTimes(1);
});

const rejected = status => ({ ok: false, status, json: async () => ({ error: 'REJECTED' }) });
const rowAt = seq => getDb().table('outbox').get(seq);
const schedule = () => enqueue({ entity: 'schedule', op: 'patch', ref_id: 'meeting',
  request: { url: '/api/schedule', method: 'PATCH', body: { title: 'new' } } });

it('discards a first 409 and successfully sends the new intent', async () => {
  const seq = await enqueue(intent('read'));
  await replay({ fetcher: async () => rejected(409) });
  await discard(seq); expect(await rowAt(seq)).toBeUndefined();
  await enqueue(intent('unread'));
  expect(await replay({ fetcher: ok })).toMatchObject({ synced: 1 });
});

it.each(['before rejection', 'after rejection'])('supersedes rejected predecessor with new intent %s, even after synced GC', async timing => {
  const seq = await enqueue(intent('read'));
  let newer;
  if (timing === 'before rejection') newer = await enqueue(intent('star'));
  await replay({ fetcher: async (_, init) => JSON.parse(init.body).status === 'read' ? rejected(409) : ok() });
  if (timing === 'after rejection') newer = await enqueue(intent('unread'));
  expect(await rowAt(seq)).toMatchObject({ knowledge_rejected: true, knowledge_superseded: true });
  expect(canRetry(await rowAt(seq))).toBe(false);
  const success = vi.fn(ok); await replay({ fetcher: success });
  expect((await rowAt(newer)).status).toBe('synced');
  await gcSynced(Date.now() + 31 * 60_000); expect(await rowAt(newer)).toBeUndefined();
  getDb().close(); _resetDbSingletonForTests();
  await retry(seq); await replay({ fetcher: success });
  expect((await rowAt(seq)).status).toBe('dead');
  expect(success).toHaveBeenCalledTimes(timing === 'after rejection' ? 1 : 0);
  await discard(seq); expect(await rowAt(seq)).toBeUndefined();
});

it('lost response followed by 401 stays ambiguous across reload and blocks discard and successors', async () => {
  const seq = await enqueue(intent('read'));
  await replay({ fetcher: async () => { throw new Error('lost response'); } });
  expect((await rowAt(seq)).knowledge_ambiguous).toBe(true);
  getDb().close(); _resetDbSingletonForTests();
  await enqueue(intent('unread'));
  const unauthorized = vi.fn(async () => rejected(401));
  await replay({ fetcher: unauthorized, ignoreBackoff: true });
  const row = await rowAt(seq);
  expect(row).toMatchObject({ knowledge_ambiguous: true, knowledge_rejected: false, status: 'dead' });
  expect(canDiscard(row)).toBe(false); expect(canRetry(row)).toBe(true);
  await discard(seq); expect(await rowAt(seq)).toBeDefined();
  const success = vi.fn(ok); await replay({ fetcher: success }); expect(success).not.toHaveBeenCalled();
  expect(unauthorized).toHaveBeenCalledTimes(1);
});

it('interrupted recovery records ambiguity before a terminal rejection', async () => {
  const seq = await legacy('in_flight');
  await enqueue(intent('star'));
  await replay({ fetcher: async () => rejected(401) });
  expect(await rowAt(seq)).toMatchObject({ knowledge_ambiguous: true, knowledge_rejected: false });
  expect(canDiscard(await rowAt(seq))).toBe(false);
  expect(await listPending()).toHaveLength(1);
});

it.each(['retry first', 'enqueue first'])('serializes rejected retry and newer enqueue atomically: %s', async order => {
  const seq = await enqueue(intent('read'));
  await replay({ fetcher: async () => rejected(409) });
  const actions = order === 'retry first'
    ? [retry(seq), enqueue(intent('star'))] : [enqueue(intent('star')), retry(seq)];
  await Promise.all(actions);
  const row = await rowAt(seq);
  if (order === 'retry first') {
    expect(row).toMatchObject({ status: 'pending', knowledge_rejected: false });
    const fail = vi.fn(async () => { throw new Error('lost retry response'); });
    await replay({ fetcher: fail }); expect(fail).toHaveBeenCalledTimes(1);
    expect((await rowAt(seq)).knowledge_ambiguous).toBe(true);
    expect(canDiscard(await rowAt(seq))).toBe(false);
    const success = vi.fn(ok); await replay({ fetcher: success }); expect(success).not.toHaveBeenCalled();
  } else {
    expect(row).toMatchObject({ status: 'dead', knowledge_superseded: true });
    const success = vi.fn(ok); await replay({ fetcher: success });
    expect(success).toHaveBeenCalledTimes(1);
    expect(JSON.parse(success.mock.calls[0][1].body).status).toBe('star');
  }
});

it('unavailable reader lock returns promptly and sends schedule outside lock without recovering readers', async () => {
  const seq = await legacy('in_flight');
  const other = await schedule(); await getDb().table('outbox').update(other, { status: 'in_flight' });
  const events = [];
  const request = vi.fn(async (name, options, callback) => {
    expect(name).toBe('osborn-knowledge-reader-outbox'); expect(options).toEqual({ ifAvailable: true });
    events.push('lock'); return callback(null);
  });
  vi.stubGlobal('navigator', { locks: { request } });
  const summary = await replay({ fetcher: async (url, init) => {
    events.push(url); expect(init.signal).toBeUndefined(); return ok();
  } });
  expect(summary).toEqual({ attempted: 1, synced: 1, failed: 0, dead: 0 });
  expect(events).toEqual(['/api/schedule', 'lock']);
  expect((await rowAt(seq)).status).toBe('in_flight');
  request.mockImplementation(async (_, options, callback) => callback({ name: 'reader' }));
  expect(await replay({ fetcher: ok })).toMatchObject({ synced: 1 });
});

it('recovers readers only inside the available lock and merges both pass summaries', async () => {
  const seq = await legacy('in_flight'); await schedule(); let locked = false;
  vi.stubGlobal('navigator', { locks: { request: async (_, options, callback) => {
    expect((await rowAt(seq)).status).toBe('in_flight'); locked = true;
    try { return await callback({}); } finally { locked = false; }
  } } });
  const summary = await replay({ fetcher: async url => {
    expect(locked).toBe(url === '/api/knowledge-read'); return ok();
  } });
  expect(summary).toEqual({ attempted: 2, synced: 2, failed: 0, dead: 0 });
  expect((await rowAt(seq)).knowledge_ambiguous).toBe(true);
});

it('bounds hanging reader fetch, blocks only same-item successors, and retries the same UUID', async () => {
  const seq = await enqueue(intent('read')); const uuid = parsed(await rowAt(seq)).event_uuid;
  await enqueue(intent('star')); await enqueue(intent('read', 'other')); await schedule();
  let signal;
  const fetcher = vi.fn(async (url, init) => {
    if (url === '/api/knowledge-read' && JSON.parse(init.body).id === id) {
      signal = init.signal; return new Promise(() => {}); // abort-ignoring fetches must also be bounded
    }
    return ok();
  });
  expect(await replay({ fetcher, readerTimeoutMs: 10 })).toEqual({ attempted: 3, synced: 2, failed: 1, dead: 0 });
  expect(signal.aborted).toBe(true);
  expect(await rowAt(seq)).toMatchObject({ knowledge_ambiguous: true, knowledge_rejected: false });
  expect(canDiscard(await rowAt(seq))).toBe(false);
  const success = vi.fn(ok); await replay({ fetcher: success, ignoreBackoff: true });
  expect(JSON.parse(success.mock.calls[0][1].body).event_uuid).toBe(uuid);
  expect(success).toHaveBeenCalledTimes(2);
});

it('bounds an error response whose JSON body never finishes', async () => {
  const seq = await enqueue(intent('read'));
  await replay({ fetcher: async () => ({ ok: false, status: 409, json: () => new Promise(() => {}) }), readerTimeoutMs: 10 });
  expect(await rowAt(seq)).toMatchObject({ knowledge_ambiguous: true, knowledge_rejected: false });
});

it.each([false, true])('preserves old unarchive in wrong read bucket before new read (has UUID: %s)', async hasUuid => {
  const entry = intent('unarchive'); if (!hasUuid) delete entry.request.body.event_uuid;
  const seq = await legacy('pending', { request: entry.request });
  expect(await enqueue(intent('read'))).not.toBe(seq);
  const sent = [];
  await replay({ fetcher: async (_, init) => {
    sent.push(JSON.parse(init.body));
    if (sent.length === 1) expect(parsed(await rowAt(seq)).event_uuid).toBe(sent[0].event_uuid);
    return ok();
  } });
  expect(sent.map(b => b.status)).toEqual(['unarchive', 'read']);
  expect(sent[0].event_uuid).toMatch(/^[0-9a-f-]{36}$/);
});

it('does not coalesce onto an unversioned body even when its bucket matches', async () => {
  const seq = await legacy(); expect(await enqueue(intent('unread'))).not.toBe(seq);
  const fetcher = vi.fn(ok); await replay({ fetcher });
  expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).status)).toEqual(['read', 'unread']);
});

it('uses first backoff tier for an interrupted attempt with attempts zero', async () => {
  const now = Date.now();
  await legacy('in_flight', { last_attempt_at: new Date(now).toISOString() });
  const fetcher = vi.fn(ok);
  await replay({ fetcher, now: now + 999 }); expect(fetcher).not.toHaveBeenCalled();
  await replay({ fetcher, now: now + 1000 }); expect(fetcher).toHaveBeenCalledTimes(1);
});

it('uses secure fallback UUIDs with v4 version, RFC variant, dashes and uniqueness at all three call sites', async () => {
  const crypto = globalThis.crypto;
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const values = Array.from({ length: 100 }, () => createReaderEventUuid());
  expect(new Set(values).size).toBe(100);
  for (const value of values) expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const mutation = intent('read'); expect(mutation.request.body.event_uuid).toHaveLength(36);
  delete mutation.request.body.event_uuid;
  const seq = await enqueue(mutation); expect(parsed(await rowAt(seq)).event_uuid).toHaveLength(36);
  const old = await legacy('pending', { ref_id: 'other', request: { ...mutation.request, body: { id: 'other', status: 'read' } } });
  await replay({ fetcher: ok }); expect(parsed(await rowAt(old)).event_uuid).toHaveLength(36);
});

it('throws a descriptive local error when secure randomness is unavailable', () => {
  vi.stubGlobal('crypto', undefined);
  expect(() => createReaderEventUuid()).toThrow('安全随机数');
  expect(() => intent('read')).toThrow('保存失败');
});

it('returns null when reader enqueue persistence fails', async () => {
  const db = getDb(); const hook = () => { throw new Error('synthetic quota failure'); };
  db.table('outbox').hook('creating', hook);
  try { expect(await enqueue(intent('read'))).toBeNull(); }
  finally { db.table('outbox').hook('creating').unsubscribe(hook); }
  expect(await listPending()).toHaveLength(0);
});

it('keeps previously attempted unversioned legacy delivery ambiguous after a later 401', async () => {
  const seq=await legacy('dead',{attempts:3});await retry(seq);
  await replay({fetcher:async()=>({ok:false,status:401,json:async()=>({error:'UNAUTHORIZED'})})});
  const row=await rowAt(seq);expect(row.knowledge_ambiguous).toBe(true);expect(canDiscard(row)).toBe(false);
});
it('orders UUID item identities case-insensitively across a lost response', async () => {
  await enqueue(intent('read',id.toUpperCase()));
  await replay({fetcher:async()=>{throw new Error('lost response');}});
  await enqueue(intent('unread',id));
  const fetcher=vi.fn(ok);await replay({fetcher});expect(fetcher).not.toHaveBeenCalled();
});
it('acknowledges concurrent durable intents even when the tail is coalesced before readback', async () => {
  const results=await Promise.all([enqueue(intent('read')),enqueue(intent('unread'))]);
  expect(results.every(seq=>seq!==null)).toBe(true);
  const pending=await listPending();expect(pending).toHaveLength(1);expect(parsed(pending[0]).status).toBe('unread');
});
