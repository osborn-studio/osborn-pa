import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { getDb, _resetDbSingletonForTests } from '../lib/local/db.js';
import { dbName, setScope, _resetScopeForTests } from '../lib/local/scope.js';
import { enqueueKnowledgeAction } from '../lib/local/knowledge-bridge.js';
import outbox from '../lib/local/outbox.js';
import { knowledgeReaderMutation } from '../lib/local/knowledge-reader-status.js';
const USER = '11111111-1111-4111-8111-111111111111', DB_NAME = dbName(USER); // the queue lives in the signed-in user's database (§3.7)
beforeEach(async () => { _resetDbSingletonForTests(); _resetScopeForTests(); setScope({ userId: USER, verified: true }); await Dexie.delete(DB_NAME); });
afterEach(async () => { getDb()?.close(); _resetDbSingletonForTests(); await Dexie.delete(DB_NAME); });
describe('reliable reader queue', () => {
  it('retains read/unread/read as 3 distinct events, ordered CAS revisions', async () => {
    for (const status of ['read','unread','read']) await enqueueKnowledgeAction({id:'item',status,revision:0,headers:{}});
    const rows=await outbox.listPending(), bodies=rows.map(r=>JSON.parse(r.request.body));
    expect(new Set(bodies.map(b=>b.event_id)).size).toBe(3);
    expect(bodies.map(b=>b.expected_revision)).toEqual([0,1,2]);
    expect(bodies.map(b=>b.status)).toEqual(['read','unread','read']);
  });
  it('never overtakes a failed or backing-off prior action; retry preserves body', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0,headers:{}});
    await enqueueKnowledgeAction({id:'item',status:'unread',revision:0,headers:{}});
    const failed=vi.fn(async()=>({ok:false,status:503}));
    await outbox.replay({fetcher:failed}); expect(failed).toHaveBeenCalledTimes(1);
    const body=failed.mock.calls[0][1].body;
    const passed=vi.fn(async(url,options)=>{const b=JSON.parse(options.body);return {ok:true,json:async()=>({event:{event_id:b.event_id,state_revision:b.expected_revision+1}})};});
    await outbox.replay({fetcher:passed}); expect(passed).not.toHaveBeenCalled();
    await outbox.replay({fetcher:passed,ignoreBackoff:true});
    expect(passed).toHaveBeenCalledTimes(2); expect(passed.mock.calls[0][1].body).toBe(body);
  });
  it('keeps the confirmed revision after synced entries are garbage collected', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0,headers:{Authorization:'never persist this'}});
    const first=(await outbox.listPending())[0]; expect(first.request.headers.Authorization).toBeUndefined();
    await outbox.replay({fetcher:async(u,o)=>({ok:true,json:async()=>({event:{event_id:JSON.parse(o.body).event_id,state_revision:1}})})});
    await outbox.gcSynced(Date.now()+3600000);
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0,headers:{}});
    expect(JSON.parse((await outbox.listPending())[0].request.body).expected_revision).toBe(1);
  });
  it('surfaces conflicts as dead letters without futile identical retries', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0,headers:{}});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0,headers:{}});
    const fetcher=vi.fn(async()=>({ok:false,status:409,json:async()=>({error:'revision_conflict',recovery:'Refresh then repeat the intended action.'})}));
    const summary=await outbox.replay({fetcher});
    expect(summary.dead).toBe(1); expect(summary.blocked).toBe(1);expect(fetcher).toHaveBeenCalledTimes(1);
    const dead=(await outbox.listDead())[0];expect(dead.last_error_code).toBe('revision_conflict');expect(dead.retryable).toBe(false);
    await outbox.retry(dead.seq);expect(await outbox.listDead()).toHaveLength(1);
    await outbox.discard(dead.seq);expect(await outbox.listDead()).toHaveLength(0);expect(await outbox.listPending()).toHaveLength(0);
  });
  it('cannot discard an exhausted action with an unknown outcome or its dependent revisions', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0,headers:{}});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0,headers:{}});
    for(let i=0;i<3;i++) await outbox.replay({fetcher:async()=>({ok:false,status:503}),ignoreBackoff:true});
    const dead=(await outbox.listDead())[0];expect(dead.retryable).toBe(true);
    expect(outbox.canDiscard(dead)).toBe(false);
    await outbox.discard(dead.seq);
    expect(await outbox.listDead()).toHaveLength(1);expect(await outbox.listPending()).toHaveLength(1);
    await outbox.retry(dead.seq);
    await outbox.replay({ignoreBackoff:true,fetcher:async(u,o)=>({ok:true,json:async()=>({event:{event_id:JSON.parse(o.body).event_id,state_revision:JSON.parse(o.body).expected_revision+1}})})});
    expect(await outbox.listPending()).toHaveLength(0);
  });
  it('serializes behavior and value feedback with immutable retry IDs', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    await enqueueKnowledgeAction({id:'item',revision:0,valueFeedback:{value:'changed_view',reason:'Synthetic reasoning',phase:'after_reading'}});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0});
    const rows=await outbox.listPending(),bodies=rows.map(r=>JSON.parse(r.request.body));
    expect(bodies.map(b=>b.expected_revision)).toEqual([0,1,2]);
    expect(rows[1].request.url).toBe('/api/knowledge-brain');
    const seen=[];let failValue=true;
    const fetcher=async(url,o)=>{const b=JSON.parse(o.body);seen.push(b);if(b.action==='value'&&failValue){failValue=false;return {ok:false,status:503};}return {ok:true,json:async()=>({event:{event_id:b.event_id,state_revision:b.expected_revision+1}})};};
    await outbox.replay({fetcher});expect(seen).toHaveLength(2);
    await outbox.replay({fetcher,ignoreBackoff:true});expect(seen).toHaveLength(4);expect(seen[1]).toEqual(seen[2]);expect(seen[3].expected_revision).toBe(2);
  });
  it('bounds receipt body reads and retains unknown delivery for retry', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    const summary=await outbox.replay({readerTimeoutMs:10,fetcher:async()=>({ok:true,json:()=>new Promise(()=>{})})});
    expect(summary.failed).toBe(1);
    const pending=(await outbox.listPending())[0];
    expect(outbox.canDiscard(pending)).toBe(false);
    expect(pending.knowledge_ambiguous).toBe(true);
  });
  it('requires the older queue to drain before accepting bridge intents and carries its revision forward', async () => {
    await outbox.enqueue(knowledgeReaderMutation('item','read',{}));
    await expect(enqueueKnowledgeAction({id:'item',status:'star',revision:0})).rejects.toThrow('之前的阅读操作');
    await outbox.replay({fetcher:async(u,o)=>({ok:true,json:async()=>({event_uuid:JSON.parse(o.body).event_uuid,bridge_revision:7})})});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0});
    expect(JSON.parse((await outbox.listPending())[0].request.body).expected_revision).toBe(7);
  });
  it('does not let an older client overtake unresolved bridge actions', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    await outbox.enqueue(knowledgeReaderMutation('item','unread',{}));
    const fetcher=vi.fn(async()=>({ok:false,status:503}));
    await outbox.replay({fetcher});
    expect(fetcher).toHaveBeenCalledTimes(1);
    await outbox.replay({fetcher});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('retains a stable event after session expiry and allows retry after login', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    for(let i=0;i<3;i++) await outbox.replay({ignoreBackoff:true,fetcher:async()=>({ok:false,status:401,json:async()=>({error:'unauthorized'})})});
    const dead=(await outbox.listDead())[0];
    expect(outbox.canRetry(dead)).toBe(true);
    await outbox.retry(dead.seq);
    expect((await outbox.listPending())[0].request.body).toBe(dead.request.body);
  });
  it('unblocks a lost response only after a matching durable rejection receipt', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0});
    await outbox.replay({fetcher:async()=>{throw new Error('network lost');}});
    await outbox.replay({ignoreBackoff:true,fetcher:async(u,o)=>({ok:false,status:409,json:async()=>({error:'revision_conflict',event_absent:true,event_id:JSON.parse(o.body).event_id})})});
    const dead=(await outbox.listDead())[0];
    expect(dead.knowledge_ambiguous).toBe(false);expect(outbox.canDiscard(dead)).toBe(true);
    await outbox.discard(dead.seq);
    expect(await outbox.listPending()).toHaveLength(0);
  });
  it('does not treat a rejection for another event as proof of non-delivery', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0});
    await outbox.replay({fetcher:async()=>{throw new Error('network lost');}});
    await outbox.replay({ignoreBackoff:true,fetcher:async()=>({ok:false,status:409,json:async()=>({error:'revision_conflict',event_absent:true,event_id:'different-event'})})});
    expect(outbox.canDiscard((await outbox.listDead())[0])).toBe(false);
  });
  it('blocks without a known revision instead of inventing history', async () => {
    await expect(enqueueKnowledgeAction({id:'item',status:'read',headers:{}})).rejects.toThrow();
    expect(await outbox.listPending()).toHaveLength(0);
  });
});
