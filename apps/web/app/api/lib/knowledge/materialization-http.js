import { createHash, timingSafeEqual } from 'node:crypto';
import { readJSON } from '../life-horizon-v2/protocol.js';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const integer = value => typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value));
const fail = (message, status=400) => { throw Object.assign(new Error(message), { publicMessage:message, status }); };
const exact = (value, keys) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) fail('MATERIALIZATION_INPUT_INVALID');
};
const reply = (body,status=200) => {
  const serialized=JSON.stringify(body);
  if (Buffer.byteLength(serialized,'utf8')>4*1024*1024) fail('MATERIALIZATION_RESPONSE_TOO_LARGE',503);
  return new Response(serialized,{status,headers:{'Content-Type':'application/json','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
};
const errors = new Set(['MATERIALIZATION_EPOCH_CHANGED','MATERIALIZATION_UNAVAILABLE','MATERIALIZATION_PATH_CONFLICT',
  'MATERIALIZATION_LEGACY_WRITER_ACTIVE','MATERIALIZATION_DEVICE_REQUIRED','MATERIALIZATION_SNAPSHOT_CHANGED','MATERIALIZATION_QUEUE_CONFLICT',
  'MATERIALIZATION_GRANT_INACTIVE']);
// An owner/device grant lasts at most 90 days (database and deployment windows both apply).
const MAX_WINDOW_SECONDS=90*86400;

// A single owner/device grant. Never forward arbitrary RPC names or scope.
export function createMaterializationHandler({env=()=>process.env, rpc, now=()=>Date.now()}) {
  return async request => {
    try {
      const e=env(), at=Math.floor(now()/1000);
      if (e.PA_MATERIALIZER_ENABLED !== 'owner' || !uuid(e.OWNER_USER_ID) || !uuid(e.PA_MATERIALIZER_DEVICE_ID)
        || !integer(e.PA_MATERIALIZER_EPOCH) || !hash(e.PA_MATERIALIZER_TOKEN_SHA256)
        || !integer(e.PA_MATERIALIZER_NOT_BEFORE) || !integer(e.PA_MATERIALIZER_EXPIRES_AT)
        || Number(e.PA_MATERIALIZER_NOT_BEFORE)>at || Number(e.PA_MATERIALIZER_EXPIRES_AT)<=at
        || Number(e.PA_MATERIALIZER_EXPIRES_AT)<=Number(e.PA_MATERIALIZER_NOT_BEFORE)
        || Number(e.PA_MATERIALIZER_EXPIRES_AT)-Number(e.PA_MATERIALIZER_NOT_BEFORE)>MAX_WINDOW_SECONDS) fail('MATERIALIZATION_TRANSPORT_UNAVAILABLE',503);
      if (request.headers.has('origin')) fail('MATERIALIZATION_UNAUTHORIZED',401);
      const token=/^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get('authorization')||'')?.[1];
      if (!token || !timingSafeEqual(createHash('sha256').update(token).digest(),Buffer.from(e.PA_MATERIALIZER_TOKEN_SHA256,'hex'))) fail('MATERIALIZATION_UNAUTHORIZED',401);
      const body=await readJSON(request);
      exact(body,['version','operation','params']);
      if(body.version!==1) fail('MATERIALIZATION_INPUT_INVALID');
      const fields={list:['p_user','p_epoch','p_after','p_limit'],list_pending:['p_user','p_epoch','p_device','p_after','p_limit'],snapshot:['p_user','p_epoch','p_item'],ack:['p_user','p_epoch','p_device','p_item','p_snapshot_token','p_document_hash']};
      if(typeof body.operation!=='string' || !Object.hasOwn(fields,body.operation)) fail('MATERIALIZATION_INPUT_INVALID');
      const p=body.params; exact(p,fields[body.operation]);
      if(p.p_user!==e.OWNER_USER_ID || p.p_epoch!==Number(e.PA_MATERIALIZER_EPOCH)
        || ((body.operation==='ack' || body.operation==='list_pending') && p.p_device!==e.PA_MATERIALIZER_DEVICE_ID)) fail('MATERIALIZATION_SCOPE_MISMATCH',403);
      const params={p_user:e.OWNER_USER_ID,p_epoch:Number(e.PA_MATERIALIZER_EPOCH)};
      if(body.operation==='list' || body.operation==='list_pending') {
        if((p.p_after!==null && !uuid(p.p_after)) || !Number.isInteger(p.p_limit) || p.p_limit<1 || p.p_limit>100) fail('MATERIALIZATION_INPUT_INVALID');
        if(body.operation==='list_pending') params.p_device=e.PA_MATERIALIZER_DEVICE_ID;
        Object.assign(params,{p_after:p.p_after,p_limit:p.p_limit});
      } else {
        if(!uuid(p.p_item)) fail('MATERIALIZATION_INPUT_INVALID');
        params.p_item=p.p_item;
        if(body.operation==='ack') {
          if(!hash(p.p_snapshot_token) || !hash(p.p_document_hash)) fail('MATERIALIZATION_INPUT_INVALID');
          Object.assign(params,{p_device:e.PA_MATERIALIZER_DEVICE_ID,p_snapshot_token:p.p_snapshot_token,p_document_hash:p.p_document_hash});
        }
      }
      // Body acquisition may cross the expiry boundary; recheck before database access.
      if(Math.floor(now()/1000)>=Number(e.PA_MATERIALIZER_EXPIRES_AT)) fail('MATERIALIZATION_UNAUTHORIZED',401);
      const {data,error}=await rpc('knowledge_materialization_device_access',{p_token_hash:e.PA_MATERIALIZER_TOKEN_SHA256,p_operation:body.operation,p_params:params});
      if(error) fail(errors.has(error.message)?error.message:'MATERIALIZATION_TRANSPORT_UNAVAILABLE',503);
      return reply(data);
    } catch(error) {
      // Never expose PostgREST details, credential/config values or raw parser text.
      const inputFailure=[400,408,413].includes(error.status);
      return reply({message:error.publicMessage||(inputFailure?'MATERIALIZATION_INPUT_INVALID':'MATERIALIZATION_TRANSPORT_UNAVAILABLE')},error.publicMessage?error.status:(inputFailure?error.status:503));
    }
  };
}
