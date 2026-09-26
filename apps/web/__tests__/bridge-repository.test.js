import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { ownedSource, exportOwnedSource, readOutbox } from '../app/api/lib/bridge/repository.js';
import { sample } from '../scripts/bridge/fixture.js';
function db(rows={}) {
 const calls=[];
 const sb={rpc:vi.fn(async name=> name==='pa_bridge_ready' ? {data:{ready:true,version:'1.0',canonical_reader:true}} : name==='pa_bridge_current_body_sha256' ? {data:createHash('sha256').update(rows.canonical_body ?? rows.saved_urls?.content ?? '','utf8').digest('hex')} : {error:{message:rows.pa_bridge_scope?.revoked_at ? 'scope_revoked':'policy_blocked'}}),from(table){const filters={};const q={select:()=>q,eq:(key,value)=>{filters[key]=value;return q;},gt:()=>q,order:()=>q,limit:()=>q,maybeSingle:async()=>{calls.push({table,filters});return {data:rows[table]??null,error:null};},then(resolve){calls.push({table,filters});return Promise.resolve({data:rows[table]??[],error:null}).then(resolve);}};return q;}};
 return {sb,calls};
}
function data(){const a=sample();return {a,rows:{saved_urls:{id:'saved',user_id:a.scope.user_id,content:a.rawText,bridge_revision:0,archived_at:null,bridge_withdrawn_at:null},pa_source_link:{content_item_id:'ci',version_id:a.record.source_ref.version_id},content_item:{id:'ci',canonical_id:a.record.source_ref.source_id,workspace_id:null},pa_source_version:{...a.record.source_version,raw_text:a.rawText,workspace_id:null},pa_bridge_grant:{policy:a.record.rights,processing_grant:a.record.grant}}};}
afterEach(()=>vi.unstubAllEnvs());
describe('owned bridge repository',()=>{
 it('compares the snapshot against the canonical body, not the legacy placeholder column',async()=>{
  const {rows,a}=data();rows.saved_urls.content='Unverified capture; extraction pending.';rows.canonical_body=a.rawText;
  const x=db(rows);const owned=await ownedSource(x.sb,a.scope.user_id,'saved');
  expect(owned.version.raw_sha256).toBe(a.record.source_ref.raw_sha256);
  expect(x.sb.rpc).toHaveBeenCalledWith('pa_bridge_current_body_sha256',{p_user:a.scope.user_id,p_saved:'saved'});
  rows.canonical_body='a different current body';await expect(ownedSource(db(rows).sb,a.scope.user_id,'saved')).rejects.toThrow('source_unavailable');
 });
 it('never distinguishes absent from other-owner records and always scopes queries',async()=>{
  const {sb,calls}=db();await expect(ownedSource(sb,'owner','other-item')).rejects.toThrow('scope_denied');expect(calls[0].filters).toEqual({id:'other-item',user_id:'owner'});
  await expect(ownedSource(sb,null,'item')).rejects.toThrow('scope_denied');expect(calls).toHaveLength(1);
 });
 it('blocks missing canonical mapping or version with repair instructions',async()=>{
  const {rows,a}=data();delete rows.pa_source_link;let x=db(rows);await expect(ownedSource(x.sb,a.scope.user_id,'saved')).rejects.toThrow('source_unavailable');
  rows.pa_source_link={content_item_id:'ci',version_id:a.record.source_ref.version_id};delete rows.pa_source_version;x=db(rows);await expect(ownedSource(x.sb,a.scope.user_id,'saved')).rejects.toThrow('source_unavailable');
 });
 it('blocks stale snapshots and workspace moves',async()=>{
  const {rows,a}=data();rows.saved_urls.content='new unsnapshotted body';let x=db(rows);await expect(ownedSource(x.sb,a.scope.user_id,'saved')).rejects.toThrow('source_unavailable');
  rows.saved_urls.content=a.rawText;rows.content_item.workspace_id='another-workspace';x=db(rows);await expect(ownedSource(x.sb,a.scope.user_id,'saved')).rejects.toThrow('scope_denied');
 });
 it('checks source/scope withdrawal before reading a grant or returning bytes',async()=>{
  vi.stubEnv('PA_BRIDGE_ENABLED','on');const {rows,a}=data();rows.pa_bridge_scope={revoked_at:new Date().toISOString()};const x=db(rows);
  await expect(exportOwnedSource(x.sb,{userId:a.scope.user_id,savedId:'saved'})).rejects.toThrow('scope_revoked');expect(x.calls.some(c=>c.table==='pa_bridge_grant')).toBe(false);
 });
 it('requires persisted explicit rights even if saved_urls and snapshots exist',async()=>{
  vi.stubEnv('PA_BRIDGE_ENABLED','on');const {rows,a}=data();delete rows.pa_bridge_grant;
  await expect(exportOwnedSource(db(rows).sb,{userId:a.scope.user_id,savedId:'saved'})).rejects.toThrow('policy_blocked');
 });
 it('pins outbox queries to resolved actor/scope, and reports partial history',async()=>{
  vi.stubEnv('PA_BRIDGE_ENABLED','on');const x=db();const result=await readOutbox(x.sb,{userId:'owner',workspaceId:'workspace',after:3});
  expect(x.calls[0].filters).toEqual({user_id:'owner',scope_key:'owner:workspace'});expect(result.history_completeness).toBe('partial');expect(result.next_cursor).toBe(3);
 });
});
