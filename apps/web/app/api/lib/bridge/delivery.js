import { digest, fail } from './json.js';
import { validate } from './contracts.js';
import { authorize } from './pack.js';
import { sourceVersion } from './repository.js';
import { requireReader, validateReceipt } from './reader.js';
export async function deliveryStatus(sb,userId,workspace=null) {
  await requireReader(sb);
  const r=await sb.rpc('pa_reader_delivery_state',{p_user:userId,p_workspace:workspace});
  if(r.error||!r.data)fail('bridge_unavailable');return r.data;
}
async function mark(sb,userId,event,status,receipt=null,error=null) {
  const r=await sb.rpc('pa_reader_delivery',{p_user:userId,p_event:event.event_id,p_hash:digest(event),p_status:status,p_receipt:receipt,p_error:error});
  if(r.error) fail('bridge_unavailable'); return r.data;
}
async function authorizeEvent(sb,userId,event) {
  if (['source.withdrawn','scope.revoked','rights.changed'].includes(event.event_type)) return;
  if (!event.source_ref) fail('source_unavailable');
  const r=await sb.rpc('pa_reader_event_context',{p_user:userId,p_event:event.event_id});
  if(r.error||!r.data)fail('bridge_unavailable');
  const {version,canonical,configs,scope_revoked}=r.data;
  if(digest(r.data.event)!==digest(event))fail('idempotency_conflict');
  if(scope_revoked)fail('scope_revoked');
  if(!version?.version_id||!canonical?.id)fail('source_unavailable');
  if(canonical.bridge_withdrawn_at)fail('source_withdrawn');
  if(canonical.workspace_id!==event.owner_scope.workspace_id)fail('scope_denied');
  for(const config of configs) {
    try { authorize({...config,source:sourceVersion(version,config.rights.policy_id),scope:event.owner_scope,purpose:'local_brain_processing',recipient:'brain-local'}); return; } catch { /* another grant may authorize this purpose */ }
  }
  fail('policy_blocked');
}
export async function prepareDelivery(sb,userId,workspace=null,retry=false) {
  const state=await deliveryStatus(sb,userId,workspace);
  const r=await sb.rpc('pa_reader_pending',{p_user:userId,p_workspace:workspace,p_retry:retry});
  if(r.error) fail('bridge_unavailable');
  const events=[], blocked=state.deliveries.filter(d=>d.status==='blocked'||(d.status==='pending'&&d.attempts>=3)).map(d=>({event_id:d.event_id,error:d.last_error||'explicit_retry_required'}));
  for(const row of r.data||[]) {
    const event=validate('FeedbackEnvelope',row.envelope), previous=row;
    if(previous?.status==='delivered') continue;
    if(!retry && (previous?.status==='blocked'||previous?.attempts>=3)) {blocked.push({event_id:event.event_id,error:'explicit_retry_required'});continue;}
    try {
      await authorizeEvent(sb,userId,event);
      // Controls carry no material; policy configuration already belongs to this owner/scope.
      await mark(sb,userId,event,'pending'); events.push(event);
    } catch(e) {await mark(sb,userId,event,'blocked',null,e.code||'bridge_unavailable');blocked.push({event_id:event.event_id,error:e.code||'bridge_unavailable'});}
  }
  return {schema_name:'pa-feedback-transfer',schema_version:'1.0',owner_scope:{user_id:userId,workspace_id:workspace},events,blocked:Array.from(new Map(blocked.filter(b=>!events.some(e=>e.event_id===b.event_id)).map(b=>[b.event_id,b])).values()),cursor:state.cursor,delivery:'pending_consumer_commit'};
}
export async function acknowledgeDelivery(sb,userId,receipts) {
  await requireReader(sb);
  if(!Array.isArray(receipts)||receipts.length>128) fail('invalid_schema');
  const validated=[];
  const accepted=[];
  for(const receipt of receipts) {
    if(!receipt||typeof receipt!=='object'||Array.isArray(receipt))fail('invalid_receipt');
    const r=await sb.from('pa_bridge_outbox').select('envelope').eq('user_id',userId).eq('event_id',receipt.input_pack_or_event_id).maybeSingle();
    if(r.error||!r.data) fail('scope_denied');
    validateReceipt(receipt,r.data.envelope);
    const d=await sb.from('pa_brain_delivery').select('input_sha256').eq('user_id',userId).eq('event_id',r.data.envelope.event_id).maybeSingle();
    if(d.error||!d.data||d.data.input_sha256!==receipt.input_sha256) fail('unprepared_receipt');
    validated.push({event:r.data.envelope,receipt});
  }
  // Validate the entire batch before writing; database failures remain safe to replay.
  for(const {event,receipt} of validated)accepted.push(await mark(sb,userId,event,'delivered',receipt));
  return {status:'accepted',deliveries:accepted};
}
