import { describe, it, expect, vi } from 'vitest';
import { saveLegacyCapture, legacyCanonicalIngestEnabled } from '../app/api/lib/knowledge/legacy-capture-adapter.js';

const userId='11111111-1111-4111-8111-111111111111';
const payload={type:'url',content:'https://example.org/article',channel:'web',extracted:{title:'标题',content:'短正文也不能丢弃。'}};
const result={ok:true,status:'queued',canonical:{id:userId,content_item_id:userId}};
function dbWith(reply={data:result,error:null}) {
  const query={select:vi.fn(()=>query),eq:vi.fn(()=>query),maybeSingle:vi.fn(async()=>({data:{capture_epoch:7},error:null}))};
  return {from:vi.fn(()=>query),rpc:vi.fn(async()=>reply),query};
}
describe('legacy canonical adapter',()=>{
  it('uses owner-scoped metadata and unknown provenance; preserves short body without trusting it',async()=>{
    const db=dbWith(); const out=await saveLegacyCapture({...payload,capture:{intent:'manual',capture_epoch:99}}, {db,userId});
    expect(out.result).toEqual(result); expect(db.query.eq).toHaveBeenCalledWith('user_id',userId);
    const [name,args]=db.rpc.mock.calls[0];expect(name).toBe('knowledge_capture_legacy');
    expect(args.p_capture).toMatchObject({intent:'import',capture_epoch:7,processing_mode:'async',supplied_body:{text:payload.extracted.content,coverage:'unknown'}});
    expect(args.p_options).toEqual({strategy:'auto',title:'标题',external:null});
  });
  it.each(['CAPTURE_EPOCH_CHANGED','LEGACY_CAPTURE_DISABLED','IDEMPOTENCY_CONFLICT','ITEM_REMOVED','LEGACY_PROJECTION_BACKFILL_REQUIRED'])(
    'returns %s without a second call, epoch rebase or old writer',async code=>{
      const db=dbWith({data:{ok:false,code},error:null});
      expect(await saveLegacyCapture(payload,{db,userId})).toEqual({error:code,code,statusCode:409});
      expect(db.rpc).toHaveBeenCalledTimes(1);expect(db.query.maybeSingle).toHaveBeenCalledTimes(1);
    });
  it('does not turn an uncertain database failure into success or a fallback write',async()=>{
    const db=dbWith({data:null,error:{message:'sensitive upstream error'}});
    expect(await saveLegacyCapture(payload,{db,userId})).toMatchObject({error:'CAPTURE_UNAVAILABLE',statusCode:503});
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not derive an external event UUID from data whose timestamp changes',async()=>{
    const db=dbWith();const p={...payload,external:{id:'same'}};
    await saveLegacyCapture(p,{db,userId});await saveLegacyCapture(p,{db,userId});
    expect(db.rpc.mock.calls[0][1].p_capture.client_event_uuid).not.toBe(db.rpc.mock.calls[1][1].p_capture.client_event_uuid);
  });
  it.each(['auto','skip','ask','overwrite'])('passes %s into the atomic decision, never probes items in JS',async strategy=>{
    const db=dbWith();await saveLegacyCapture({...payload,strategy},{db,userId});
    expect(db.from.mock.calls).toEqual([['knowledge_capture_account']]);
    expect(db.rpc.mock.calls[0][1].p_options.strategy).toBe(strategy);
  });
  it('rejects excessive metadata before a write',async()=>{
    const db=dbWith();expect(await saveLegacyCapture({...payload,external:{id:'x'.repeat(20000)}},{db,userId})).toMatchObject({statusCode:400});
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('rollout is separate, owner scoped, and cannot enable all production accounts',()=>{
    expect(legacyCanonicalIngestEnabled(userId,{KNOWLEDGE_CAPTURE_V2:'owner',OWNER_USER_ID:userId})).toBe(false);
    expect(legacyCanonicalIngestEnabled(userId,{KNOWLEDGE_LEGACY_INGEST_V2:'owner',OWNER_USER_ID:userId})).toBe(true);
    expect(legacyCanonicalIngestEnabled('22222222-2222-4222-8222-222222222222',{KNOWLEDGE_LEGACY_INGEST_V2:'owner',OWNER_USER_ID:userId})).toBe(false);
    expect(legacyCanonicalIngestEnabled(userId,{KNOWLEDGE_LEGACY_INGEST_V2:'on',VERCEL_ENV:'production',NODE_ENV:'production'})).toBe(false);
  });
  it.each([
    {extracted:{title:'x'.repeat(1025)}}, {external:{id:'x'.repeat(1025)}}, {external:{id:5}},
    {external:{id:'valid',imported_at:'not a date'}}, {external:{id:'valid',imported_at:'2026-02-31T00:00:00Z'}},
    {external:{id:'valid',source_path:'bad\0path'}},
  ])('invalid options are a terminal 400, not a retryable service error: %j',async patch=>{
    const db=dbWith();expect(await saveLegacyCapture({...payload,...patch},{db,userId})).toMatchObject({statusCode:400,code:'INVALID_LEGACY_OPTIONS'});
    expect(db.rpc).not.toHaveBeenCalled();expect(db.from).not.toHaveBeenCalled();
  });
  it('invalid content types fail before URL inspection',async()=>{
    const db=dbWith();expect(await saveLegacyCapture({...payload,content:42},{db,userId})).toMatchObject({statusCode:400,code:'INVALID_CAPTURE'});
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
