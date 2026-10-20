import { randomUUID } from 'node:crypto';
import { resolveAuthorizedUser } from '../auth/resolve-user.js';
import { getServiceSupabase } from './supabase.js';

import { knowledgeReaderEnabled } from './reader-rollout.js';
export { knowledgeReaderEnabled } from './reader-rollout.js';
export const isUUID = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function readerResponse(data,status=200) {
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}
export function readerError(code,status,extra={}) {
  return readerResponse({error:{code,message:code,retryable:status===503,request_id:randomUUID(),...extra}},status);
}
export async function readBoundedJson(request, limit=16384) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw Object.assign(new Error('INVALID_JSON'),{status:400});
  const reader=request.body?.getReader(); if(!reader) throw Object.assign(new Error('INVALID_JSON'),{status:400});
  let total=0; const chunks=[];
  try {
    while(true) {
      const {done,value}=await reader.read(); if(done) break;
      total+=value.byteLength; if(total>limit) { await reader.cancel(); throw Object.assign(new Error('BODY_TOO_LARGE'),{status:413}); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { reader.releaseLock(); }
}
function commandPayload(kind,body) {
  if(!body || !isUUID(body.event_uuid) || !Number.isSafeInteger(body.expected_version) || body.expected_version<0) throw new Error('INVALID_COMMAND');
  if(kind==='value') {
    if(!['after_read','expectation'].includes(body.phase) || !Number.isInteger(body.value) || body.value<0 || body.value>100) throw new Error('INVALID_VALUE');
    const reasons=body.reasons ?? [];
    if(!Array.isArray(reasons) || reasons.length>8 || reasons.some(v=>typeof v!=='string' || v.length>120)) throw new Error('INVALID_REASONS');
    if(body.based_on_revision_id!=null && !isUUID(body.based_on_revision_id)) throw new Error('INVALID_REVISION');
    return {action:'value',payload:{phase:body.phase,value:body.value,reasons,based_on_revision_id:body.based_on_revision_id ?? null}};
  }
  if(!['complete','reopen','progress'].includes(body.action)) throw new Error('INVALID_ACTION');
  if(body.action==='progress') {
    if(!isUUID(body.revision_id) || !body.anchor || typeof body.anchor!=='object' || Array.isArray(body.anchor)) throw new Error('INVALID_PROGRESS');
    return {action:'progress',payload:{revision_id:body.revision_id,anchor:body.anchor}};
  }
  return {action:body.action,payload:{}};
}
export function createReaderCommandHandler(kind,{enabled=knowledgeReaderEnabled,resolveUser=resolveAuthorizedUser,getDatabase=getServiceSupabase}={}) {
  return async (request,itemId)=>{
    if(!(await enabled())) return readerError('NOT_FOUND',404);
    try {
      const identity=await resolveUser(request);
      if(!identity.userId) return readerError('UNAUTHORIZED',401);
      if(!(await enabled(identity.userId))) return readerError('NOT_FOUND',404);
      if(identity.source==='session' && request.headers.get('origin')!==new URL(request.url).origin) return readerError('ORIGIN_REJECTED',403);
      if(!isUUID(itemId)) return readerError('NOT_FOUND',404);
      let body,command;
      try { body=await readBoundedJson(request); command=commandPayload(kind,body); }
      catch(error) { return readerError(error.status===413?'BODY_TOO_LARGE':'INVALID_COMMAND',error.status===413?413:400); }
      const {data,error}=await getDatabase().rpc('knowledge_reader_command',{
        p_user:identity.userId,p_item:itemId,p_event:body.event_uuid,p_action:command.action,p_payload:command.payload,p_expected_version:body.expected_version,
      });
      if(error) {
        if(error.message==='NOT_FOUND') return readerError('NOT_FOUND',404);
        if(['VERSION_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(error.message)) {
          let extra={}; try { const version=JSON.parse(error.details).current_version; if(Number.isSafeInteger(version)&&version>=0) extra={current_version:version}; } catch {}
          return readerError(error.message,409,extra);
        }
        if(error.code==='22023' || error.code==='22P02') return readerError('INVALID_COMMAND',400);
        return readerError('TEMPORARILY_UNAVAILABLE',503);
      }
      return readerResponse(data);
    } catch { return readerError('TEMPORARILY_UNAVAILABLE',503); }
  };
}
