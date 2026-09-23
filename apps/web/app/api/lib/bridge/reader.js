import { throwBridgeRejection } from './service.js';
import { canonicalize, digest, sha256, fail } from './json.js';
import { validate } from './contracts.js';
import { verifyResultPack, requireDailyBaseline } from './result-pack.js';
import { requireBridge } from './service.js';
export const same = (a,b) => canonicalize(a) === canonicalize(b);
export const VALUE_TYPES = ['worth_reading','defer','not_relevant','changed_view','action_taken'];
export async function requireReader(sb) {
  await requireBridge(sb);
  if (process.env.PA_READER_BRIDGE_ENABLED !== 'on') fail('reader_bridge_disabled');
  // D1 cloud authorization/transport is not frozen. Local grants cannot enable cloud processing.
  if (process.env.PA_READER_BRIDGE_DEPLOYMENT !== 'local_conformance') fail('deployment_not_configured');
  const r = await sb.rpc('pa_reader_ready');
  if (r.error || r.data !== true) fail('bridge_not_ready');
}
export async function importResult(sb, userId, files) {
  await requireReader(sb);
  const pack = verifyResultPack(files);
  if (pack.result.owner_scope.user_id !== userId) fail('scope_denied');
  if (pack.result.evaluation_mode!=='baseline' || pack.result.exposure_status!=='independent' || pack.result.review_status!=='accepted') fail('not_daily_baseline');
  const ref=pack.result.source_refs[0];
  const link=await sb.from('pa_source_version').select('content_item_id').eq('user_id',userId).eq('version_id',ref.version_id).maybeSingle();
  if(link.error||!link.data)fail('source_unavailable');
  const alias=await sb.from('pa_source_link').select('saved_url_id').eq('user_id',userId).eq('content_item_id',link.data.content_item_id).eq('version_id',ref.version_id).limit(1).maybeSingle();
  if(alias.error||!alias.data)fail('source_unavailable');
  const context=await readerContext(sb,userId,alias.data.saved_url_id);
  const current=context.sources.find(s=>s.saved_id===alias.data.saved_url_id);
  if(!current || !same(pack.result.owner_scope,{user_id:userId,workspace_id:current.workspace_id||null}))fail('scope_denied');
  if(pack.displayText!==null || pack.references.claims.some(c=>c.quote!==null||c.text!==null) || pack.researchCandidates.length) {
    const projection=projectResult({...context,results:[pack]},{userId,savedId:alias.data.saved_url_id});
    if(projection.status!=='current')fail(projection.status);
  }
  // Authorized operator imports files; package metadata does not confer read access.
  const row = { user_id: userId, revision_id: pack.result.revision_id, payload_digest: pack.manifest.payload_digest, generated_at: pack.result.generated_at, pack };
  const existing = await sb.from('pa_brain_result').select('payload_digest').eq('user_id',userId).eq('revision_id',row.revision_id).maybeSingle();
  if (existing.error) fail('bridge_unavailable');
  if (existing.data) {
    if (existing.data.payload_digest !== row.payload_digest) fail('idempotency_conflict');
    return { status:'duplicate', revision_id:row.revision_id };
  }
  const result = await sb.from('pa_brain_result').insert(row);
  if (result.error?.code==='23505') {
    const concurrent=await sb.from('pa_brain_result').select('payload_digest').eq('user_id',userId).eq('revision_id',row.revision_id).maybeSingle();
    if(concurrent.error||!concurrent.data)fail('bridge_unavailable');
    if(concurrent.data.payload_digest!==row.payload_digest)fail('idempotency_conflict');
    return {status:'duplicate',revision_id:row.revision_id};
  }
  if(result.error)fail('bridge_unavailable');
  return { status:'accepted', revision_id:row.revision_id, visibility:'requires_current_authorization' };
}
export function projectResult(context, {userId,savedId,now=new Date()}) {
  const current = context.sources.find(s => s.saved_id === savedId);
  if (!current) return { status:'source_unavailable' };
  const scope = { user_id:userId, workspace_id:current.workspace_id || null };
  const pack = context.results.find(p=>p.result.evaluation_mode==='baseline' && p.result.exposure_status==='independent' && p.result.review_status==='accepted');
  if (!pack) return { status:'no_result' };
  if (!pack.result.source_refs.length || digest(pack.manifest.payload_manifest)!==pack.manifest.payload_digest || (pack.stored_payload_digest!==undefined && pack.stored_payload_digest!==pack.manifest.payload_digest)) return {status:'hash_mismatch'};
  if (!same(pack.result.owner_scope,scope)) return { status:'scope_denied' };
  // Never serve prior revisions as a fallback when the newest result is invalid.
  if (pack.result.validity !== 'current') return { status:pack.result.validity };
  for (const ref of pack.result.source_refs) {
    const sources = context.sources.filter(s => s.source_id === ref.source_id);
    const matching = sources.find(s => s.version_id === ref.version_id && s.raw_sha256 === ref.raw_sha256 && s.content_hash === ref.raw_sha256 && s.workspace_id === scope.workspace_id && s.version_workspace_id === scope.workspace_id);
    if (sources.some(s=>s.withdrawn || s.scope_revoked)) return { status:'withdrawn' };
    if (!matching || (ref.source_id===current.source_id && current.version_id!==ref.version_id)) return { status:'version_mismatch' };
  }
  try {
    const text = requireDailyBaseline(pack,{ ownerScope:scope,now,trustedDisplayConfigs:context.configs });
    // Quote spans resolve against the current owned immutable version, never an imported URL.
    for (const claim of pack.references.claims) {
      const source = context.sources.find(s=>s.version_id===claim.source_ref.version_id);
      const normalized = source.raw_text?.replace(/\r\n?/g,'\n');
      if (sha256(normalized||'')!==source.normalized_text_sha256 || source.normalized_text_sha256!==claim.span.normalized_text_sha256 || !normalized || claim.span.end>Buffer.byteLength(normalized) || (claim.quote!==null && Buffer.from(normalized).subarray(claim.span.start,claim.span.end).toString('utf8')!==claim.quote)) return { status:'citation_invalid' };
    }
    return { status:'current', result:{ payload_digest:pack.manifest.payload_digest, revision_id:pack.result.revision_id, previous_revision_id:pack.result.previous_revision_id, generated_at:pack.result.generated_at, text, source_refs:pack.result.source_refs,
      references:pack.references.claims.map(c=>({ claim_id:c.claim_id, text:c.text, quote:c.quote, source_ref:c.source_ref, span:c.span })) } };
  } catch(e) { return { status:e.code || 'policy_blocked' }; }
}
export async function readerContext(sb,userId,savedId) {
  await requireReader(sb);
  const r=await sb.rpc('pa_reader_context',{p_user:userId,p_saved:savedId});
  if(r.error) fail(r.error.message?.includes('scope_denied')?'scope_denied':'bridge_unavailable');
  return r.data;
}
export async function readResult(sb,userId,savedId) {
  const context=await readerContext(sb,userId,savedId),source=context.sources.find(s=>s.saved_id===savedId);
  const export_grants=(!source||source.withdrawn||source.scope_revoked)?[]:(context.configs||[]).filter(c=>c.grant?.purpose==='alpha_research_import'&&c.grant.recipient_system==='alpha-local'&&c.grant.input_selector.source_ids.includes(source.source_id)&&Date.parse(c.grant.valid_until)>Date.now()&&Date.parse(c.rights.valid_until)>Date.now()&&c.rights.redistribution==='allowed'&&same(c.grant.scope,{user_id:userId,workspace_id:source.workspace_id})).map(c=>c.grant.grant_id);
  return {...projectResult(context,{userId,savedId}),owner_scope:{user_id:userId,workspace_id:source?.workspace_id||null},export_grants};
}
export async function valueEvent(sb,userId,body) {
  await requireReader(sb);
  if (!VALUE_TYPES.includes(body.value) || !['before_reading','after_reading'].includes(body.phase) || typeof body.reason!=='string' || !body.reason.trim() || body.reason.length>2048) fail('invalid_schema');
  const config={phase:body.phase,reason:body.reason,rubric_version:'pa-reading-value/1.0'};
  if (!Number.isSafeInteger(body.expected_revision) || body.expected_revision<0 || !(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(body.event_id||'') || typeof body.occurred_at!=='string' || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(body.occurred_at) || !Number.isFinite(Date.parse(body.occurred_at))) fail('invalid_schema');
  const r=await sb.rpc('pa_bridge_event',{p_user:userId,p_saved:body.id,p_event:body.event_id,p_type:`reading.value.${body.value}`,p_expected:body.expected_revision,p_config:config,p_occurred_at:body.occurred_at});
  if(r.error) fail(['scope_denied','source_unavailable','source_withdrawn','revision_conflict','idempotency_conflict','invalid_schema'].find(c=>r.error.message?.includes(c)) || 'bridge_unavailable');
  throwBridgeRejection(r.data,body.event_id);
  validate('FeedbackEnvelope',r.data.event);
  return {...r.data,delivery:'outbox_pending'};
}
export function validateReceipt(receipt,event) {
  if (!receipt || receipt.consumer!=='brain-local' || !['accepted','duplicate'].includes(receipt.status) || receipt.input_pack_or_event_id!==event.event_id || receipt.input_sha256!==digest(event) || !Array.isArray(receipt.consumer_record_refs) || !receipt.consumer_record_refs.length || !Number.isSafeInteger(receipt.next_cursor) || receipt.next_cursor<0 || !Number.isFinite(Date.parse(receipt.received_at))) fail('invalid_receipt');
  return receipt;
}
