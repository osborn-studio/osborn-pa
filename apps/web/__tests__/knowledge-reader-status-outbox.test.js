import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDb, DB_NAME, _resetDbSingletonForTests } from '../lib/local/db.js';
import { enqueue, replay, retry, discard, canDiscard, listPending, listDead } from '../lib/local/outbox.js';
import { knowledgeReaderMutation } from '../lib/local/knowledge-reader-status.js';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const intent = (status, item = id) => knowledgeReaderMutation(item, status, { 'Content-Type': 'application/json' });
const parsed = row => typeof row.request.body === 'string' ? JSON.parse(row.request.body) : row.request.body;
const ok = () => ({ ok: true, status: 200 });
beforeEach(async () => { _resetDbSingletonForTests(); await Dexie.delete(DB_NAME); });
afterEach(async () => { vi.restoreAllMocks(); getDb()?.close(); _resetDbSingletonForTests(); await Dexie.delete(DB_NAME); });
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

it('dead-letters typed nonretryable rejection immediately and explains protected discard', async () => {
  const seq=await enqueue(intent('star'));
  expect(canDiscard((await listPending())[0])).toBe(true);
  const fetcher=vi.fn(async()=>({ok:false,status:409,json:async()=>({error:'LEGACY_READER_DRIFT'})}));
  await replay({fetcher});const [row]=await listDead();
  expect(row.seq).toBe(seq);expect(row.last_error).toBe('LEGACY_READER_DRIFT');expect(canDiscard(row)).toBe(false);
  await replay({fetcher,ignoreBackoff:true});expect(fetcher).toHaveBeenCalledTimes(1);
});
