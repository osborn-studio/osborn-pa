import {NextResponse} from 'next/server';
import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {bridgeError} from '../lib/bridge/service.js';
import {parseStrict,fail} from '../lib/bridge/json.js';
import {importResult,readResult,readerContext,projectResult,valueEvent,requireReader} from '../lib/bridge/reader.js';
import {deliveryStatus,prepareDelivery,acknowledgeDelivery} from '../lib/bridge/delivery.js';
import {buildCandidatePack} from '../lib/bridge/candidate-pack.js';
import {exportOwnedSource} from '../lib/bridge/repository.js';
async function identity(request){const {userId}=await resolveAuthorizedUser(request);if(!userId)fail('scope_denied');return userId;}
const response=data=>NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}});
function errorResponse(error){const r=bridgeError(error);return NextResponse.json(r.body,{status:r.status,headers:{'Cache-Control':'private, no-store'}});}
export async function GET(request){try{
  const userId=await identity(request),sb=getServiceSupabase(),q=new URL(request.url).searchParams;
  if(q.get('action')==='scopes'){await requireReader(sb);const r=await sb.from('pa_bridge_scope').select('workspace_id,sequence,revoked_at').eq('user_id',userId);if(r.error)fail('bridge_unavailable');return response({scopes:r.data||[]});}
  if(q.get('action')==='delivery')return response(await deliveryStatus(sb,userId,q.get('workspace')));
  const view=await readResult(sb,userId,q.get('id'));
  if(q.get('claim')) {
    if(view.status!=='current')return response(view);
    const claim=view.result.references.find(c=>c.claim_id===q.get('claim'));if(!claim)fail('scope_denied');
    return response({status:'current',citation:claim});
  }
  return response(view);
}catch(e){return errorResponse(e);}}
export async function POST(request){try{
  const origin=request.headers.get('origin');
  const publicOrigin=process.env.PA_READER_PUBLIC_ORIGIN ? new URL(process.env.PA_READER_PUBLIC_ORIGIN).origin : new URL(request.url).origin;
  if(origin && origin!==publicOrigin)fail('scope_denied');
  if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))fail('invalid_schema');
  const userId=await identity(request),sb=getServiceSupabase();
  const stream=request.body?.getReader();if(!stream)fail('invalid_schema');let size=0;const chunks=[];
  try{for(;;){const {done,value}=await stream.read();if(done)break;size+=value.length;if(size>2*1024*1024)fail('input_limit');chunks.push(Buffer.from(value));}}finally{await stream.cancel();}
  const body=parseStrict(Buffer.concat(chunks));
  if(body.action==='import') {
    if(!body.files||typeof body.files!=='object'||Array.isArray(body.files))fail('invalid_schema');
    const files=Object.fromEntries(Object.entries(body.files).map(([p,v])=>{if(typeof v!=='string')fail('invalid_schema');return [p,Buffer.from(v)];}));
    return response(await importResult(sb,userId,files));
  }
  if(body.action==='value')return response(await valueEvent(sb,userId,body));
  if(body.action==='prepare')return response(await prepareDelivery(sb,userId,body.workspace_id||null,body.retry===true));
  if(body.action==='ack')return response(await acknowledgeDelivery(sb,userId,body.receipts));
  if(body.action==='purge'){
    await requireReader(sb);
    const r=await sb.from('pa_brain_result').delete().eq('user_id',userId).eq('revision_id',body.revision_id);if(r.error)fail('bridge_unavailable');return response({status:'purged'});
  }
  if(body.action==='candidate'){
    const context=await readerContext(sb,userId,body.id);
    const current=context.sources.find(s=>s.saved_id===body.id);if(!current)fail('source_unavailable');if(current.withdrawn)fail('source_withdrawn');if(current.scope_revoked)fail('scope_revoked');
    const sourcePack=await exportOwnedSource(sb,{userId,savedId:body.id,grantId:body.grant_id,purpose:'alpha_research_import',recipient:'alpha-local',producerCommit:process.env.PA_BRIDGE_PRODUCER_COMMIT});
    const record=parseStrict(sourcePack.files['source.json']);
    const view=projectResult(context,{userId,savedId:body.id});
    const wikiReference=view.status==='current'?{revision_id:view.result.revision_id,source_ref:record.source_ref,result_payload_digest:view.result.payload_digest}:null;
    return response(buildCandidatePack({sourcePack,wikiReference,reason:body.reason,companyName:body.company_name,userId,confirmExport:body.confirm_export,producerCommit:process.env.PA_BRIDGE_PRODUCER_COMMIT,scope:record.source_ref.owner_scope,trustedConfig:{rights:record.rights,grant:record.grant}}));
  }
  fail('invalid_schema');
}catch(e){return errorResponse(e);}}
