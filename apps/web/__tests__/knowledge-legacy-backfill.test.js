import { describe,it,expect,vi } from 'vitest';
import { planLegacyImport,applyLegacyImport,validateManifest } from '../scripts/knowledge-legacy-backfill.mjs';
const user='11111111-1111-4111-8111-111111111111';
const id='22222222-2222-4222-8222-222222222222';
const id2='33333333-3333-4333-8333-333333333333';
const item='44444444-4444-4444-8444-444444444444';
const project='https://synthetic.supabase.co';
const now=Date.parse('2026-09-20T12:00:00Z');
const row={id,source_hash:'a'.repeat(64),url:'https://example.org/a#fragment',url_norm:'https://example.org/a',state:'ready'};
const manifest=()=>({version:'legacy-saved-import-v1',project,user_id:user,capture_epoch:1,created_at:new Date(now).toISOString(),rows:[{...row},{...row,id:id2,url:'https://example.org/b',url_norm:'https://example.org/b'}]});
describe('legacy import operator contract',()=>{
 it('rejects wrong project, stale plans, duplicate IDs and altered normalized URLs before a write',async()=>{
  for(const change of [{project:'https://other.supabase.co'},{created_at:'2020-01-01T00:00:00Z'},{rows:[row,row]},{rows:[{...row,url_norm:'https://other.org/'}]},{capture_epoch:-1}]){
   const rpc=vi.fn(); await expect(applyLegacyImport({rpc,manifest:{...manifest(),...change},project,now})).rejects.toThrow();expect(rpc).not.toHaveBeenCalled();
  }
 });
 it('stops on uncertain HTTP commit instead of advancing or retrying',async()=>{
  const rpc=vi.fn().mockRejectedValue(new Error('private body MUST NOT LEAK'));const events=[];
  expect(await applyLegacyImport({rpc,manifest:manifest(),project,now,onResult:async x=>events.push(x)})).toMatchObject({uncertain:1,imported:0});
  expect(rpc).toHaveBeenCalledTimes(1);expect(events).toEqual([{id,status:'uncertain',code:'LEGACY_IMPORT_RPC_FAILED'}]);
 });
 it('distinguishes a proven SQL rollback from an uncertain gateway response',async()=>{
  for(const [error,field] of [[{code:'23503'},'conflict'],[{code:'504',message:'gateway timeout'},'uncertain']]){
   const rpc=vi.fn().mockResolvedValue({error});
   expect(await applyLegacyImport({rpc,manifest:manifest(),project,now})).toMatchObject({[field]:1});
   expect(rpc).toHaveBeenCalledTimes(1);
  }
 });
 it('reports path-review holds and continues the next independent row',async()=>{
  const rpc=vi.fn().mockResolvedValueOnce({data:{ok:false,code:'LEGACY_PATH_REVIEW_REQUIRED'}})
   .mockResolvedValueOnce({data:{ok:true,status:'imported',item_id:item}});
  const events=[];expect(await applyLegacyImport({rpc,manifest:manifest(),project,now,onResult:async x=>events.push(x)}))
   .toMatchObject({review:1,imported:1,conflict:0});
  expect(events[0]).toEqual({id,status:'review',code:'LEGACY_PATH_REVIEW_REQUIRED'});expect(rpc).toHaveBeenCalledTimes(2);
 });
 it('stops an erased/revoked epoch and never applies the rest',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{ok:false,code:'CAPTURE_EPOCH_CHANGED'}});
  expect(await applyLegacyImport({rpc,manifest:manifest(),project,now})).toMatchObject({conflict:1});expect(rpc).toHaveBeenCalledTimes(1);
 });
 it('reconciles a previous commit through the same row/hash identity',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{ok:true,status:'already_imported',item_id:item}});
  expect(await applyLegacyImport({rpc,manifest:manifest(),project,now})).toMatchObject({already_imported:2,imported:0});
  expect(rpc.mock.calls[0][1]).toMatchObject({p_saved_id:id,p_source_hash:row.source_hash,p_capture_epoch:1,p_user:user});
 });
 it('holds all normalized URL collision members and non-web URLs without writes',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{capture_epoch:1,rows:[
   {id,source_hash:row.source_hash,url:'https://example.org/a?utm_source=x'},
   {id:id2,source_hash:row.source_hash,url:'https://example.org/a'},
   {id:item,source_hash:row.source_hash,url:'obsidian://open'},
  ]}});
  const plan=await planLegacyImport({rpc,userId:user,project,now});expect(plan.rows.map(x=>x.state)).toEqual(['review','review','review']);
  expect(rpc).toHaveBeenCalledTimes(1);expect(rpc.mock.calls[0][0]).toBe('knowledge_legacy_import_plan');
 });
 it('rejects nonadvancing metadata pagination',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{capture_epoch:1,rows:[{id:id2,source_hash:row.source_hash,url:row.url},{id,source_hash:row.source_hash,url:row.url}]}});
  await expect(planLegacyImport({rpc,userId:user,project,now})).rejects.toThrow('INVALID_IMPORT_PLAN_RESPONSE');
 });
 it('plans known note clips by body hash without sending the original body to apply',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{capture_epoch:1,rows:[{id,source_hash:row.source_hash,url:'note:old',source_type:'note_clip',body_hash:'b'.repeat(64)}]}});
  const plan=await planLegacyImport({rpc,userId:user,project,now});expect(plan.rows[0]).toMatchObject({identity_kind:'body',url_norm:null,state:'ready'});
  const writer=vi.fn().mockResolvedValue({data:{ok:true,status:'imported',item_id:item}});
  expect(await applyLegacyImport({rpc:writer,manifest:plan,project,now})).toMatchObject({imported:1});
  expect(writer.mock.calls[0][1]).toMatchObject({p_saved_id:id,p_url_norm:null});expect(writer.mock.calls[0][1]).not.toHaveProperty('body_text');
 });
 it('validates a fresh manifest without transforming original URLs',()=>{
  const value=manifest();expect(validateManifest(value,{project,now})).toBe(value);expect(value.rows[0].url).toContain('#fragment');
 });
});
