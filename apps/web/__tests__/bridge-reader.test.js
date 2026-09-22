import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { DB_NAME, getDb, _resetDbSingletonForTests } from '../lib/local/db.js';
import { enqueueKnowledgeAction } from '../lib/local/knowledge-bridge.js';
import outbox from '../lib/local/outbox.js';
beforeEach(async () => { _resetDbSingletonForTests(); await Dexie.delete(DB_NAME); });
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
  it('discarding an exhausted transient action also removes dependent revisions', async () => {
    await enqueueKnowledgeAction({id:'item',status:'read',revision:0,headers:{}});
    await enqueueKnowledgeAction({id:'item',status:'star',revision:0,headers:{}});
    for(let i=0;i<3;i++) await outbox.replay({fetcher:async()=>({ok:false,status:503}),ignoreBackoff:true});
    const dead=(await outbox.listDead())[0];expect(dead.retryable).toBe(true);
    await outbox.discard(dead.seq);
    expect(await outbox.listDead()).toHaveLength(0);expect(await outbox.listPending()).toHaveLength(0);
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
  it('blocks without a known revision instead of inventing history', async () => {
    await expect(enqueueKnowledgeAction({id:'item',status:'read',headers:{}})).rejects.toThrow();
    expect(await outbox.listPending()).toHaveLength(0);
  });
});
