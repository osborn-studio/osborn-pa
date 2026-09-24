import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import {prepareDelivery,acknowledgeDelivery} from '../app/api/lib/bridge/delivery.js';
import {digest} from '../app/api/lib/bridge/json.js';
import {sample} from '../scripts/bridge/fixture.js';
const f=sample(),uid=f.scope.user_id;
function event(id='66666666-6666-4666-8666-666666666666'){return {schema_name:'feedback-envelope',schema_version:'1.0',event_id:id,producer:'pa',owner_scope:f.scope,actor_ref:uid,source_ref:f.record.source_ref,pa_item_id:'44444444-4444-4444-8444-444444444444',event_type:'knowledge.read',semantic_version:'1.0',origin:'pa_reader',plan_id:null,state_after:{read_at:null,starred_at:null,archived_at:null,withdrawn_at:null,scope_revoked:false,rights_policy_ref:null},state_revision:1,occurred_at:f.now.toISOString(),received_at:f.now.toISOString(),producer_sequence:1,idempotency_key:id,history_completeness:'partial'};}
function db(e=event()){
 const deliveries=[];
 const sb={rpc:vi.fn(async(name,p)=>{
  if(name==='pa_bridge_ready')return {data:{ready:true,version:'1.0',canonical_reader:true}};
  if(name==='pa_reader_ready')return {data:true};
  if(name==='pa_reader_delivery_state')return {data:{cursor:0,deliveries}};
  if(name==='pa_reader_pending'){const d=deliveries.find(d=>d.event_id===e.event_id);return {data:d?.status==='delivered'||(!p.p_retry&&(d?.status==='blocked'||d?.attempts>=3))?[]:[{envelope:e,...d}]};}
  if(name==='pa_reader_event_context')return {data:{event:e,version:{version_id:e.source_ref.version_id,...f.record.source_version,raw_text:'text'},canonical:{id:'owned',workspace_id:null},scope_revoked:false,configs:[]}};
  if(name==='pa_reader_delivery'){let row=deliveries.find(d=>d.event_id===p.p_event);if(!row){row={event_id:p.p_event,attempts:0};deliveries.push(row);}Object.assign(row,{status:p.p_status,input_sha256:p.p_hash});if(p.p_status==='pending')row.attempts++;return {data:row};}
 }),from(name){let singleton=false;const q={select:()=>q,eq:()=>q,gt:()=>q,order:()=>q,limit:()=>q,maybeSingle:()=>{singleton=true;return q;},then(resolve){const data=name==='pa_brain_cursor'?null:name==='pa_bridge_outbox'?(singleton?{envelope:e}:[{envelope:e}]):singleton?(deliveries[0]||null):deliveries;return Promise.resolve({data}).then(resolve);}};return q;}};return {sb,deliveries,e};
}
beforeEach(()=>{vi.stubEnv('PA_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_DEPLOYMENT','local_conformance');});afterEach(()=>vi.unstubAllEnvs());
describe('explicit delivery',()=>{
 it('does not extend local grants to a cloud deployment',async()=>{vi.stubEnv('PA_READER_BRIDGE_DEPLOYMENT','cloud');const {sb}=db();await expect(prepareDelivery(sb,uid)).rejects.toThrow('deployment_not_configured');});
 it('blocks ungranted event bodies instead of exporting reason/text',async()=>{const {sb,deliveries}=db();const r=await prepareDelivery(sb,uid);expect(r.events).toEqual([]);expect(r.blocked[0].error).toBe('policy_blocked');expect(deliveries[0].status).toBe('blocked');});
 it('allows revocation controls and requires explicit retry after three exports',async()=>{const e=event();e.event_type='scope.revoked';e.state_after.scope_revoked=true;const {sb,deliveries}=db(e);for(let i=0;i<3;i++)expect((await prepareDelivery(sb,uid)).events).toHaveLength(1);expect((await prepareDelivery(sb,uid)).events).toHaveLength(0);expect((await prepareDelivery(sb,uid,null,true)).events).toHaveLength(1);expect(deliveries[0].attempts).toBe(4);});
 it('does not report a successfully retried event as blocked',async()=>{const e=event();e.event_type='scope.revoked';const {sb,deliveries}=db(e);await prepareDelivery(sb,uid);deliveries[0].status='blocked';const r=await prepareDelivery(sb,uid,null,true);expect(r.events).toHaveLength(1);expect(r.blocked).toEqual([]);});
 it('prevalidates a batch before committing any receipts',async()=>{const e=event();e.event_type='scope.revoked';const {sb,deliveries}=db(e);await prepareDelivery(sb,uid);const receipt={consumer:'brain-local',status:'accepted',input_pack_or_event_id:e.event_id,input_sha256:digest(e),consumer_record_refs:['committed'],received_at:f.now.toISOString(),next_cursor:1};await expect(acknowledgeDelivery(sb,uid,[receipt,null])).rejects.toThrow('invalid_receipt');expect(deliveries[0].status).toBe('pending');});
 it('acknowledges only prepared exact hashes after consumer acceptance',async()=>{const e=event();e.event_type='scope.revoked';const {sb}=db(e);const receipt={consumer:'brain-local',status:'accepted',input_pack_or_event_id:e.event_id,input_sha256:digest(e),consumer_record_refs:['committed'],received_at:f.now.toISOString(),next_cursor:100};await expect(acknowledgeDelivery(sb,uid,[receipt])).rejects.toThrow('unprepared_receipt');await prepareDelivery(sb,uid);await expect(acknowledgeDelivery(sb,uid,[{...receipt,input_sha256:'a'.repeat(64)}])).rejects.toThrow('invalid_receipt');const r=await acknowledgeDelivery(sb,uid,[receipt]);expect(r.deliveries[0].status).toBe('delivered');expect(sb.rpc.mock.calls.filter(c=>c[0]==='pa_reader_delivery').at(-1)[1]).not.toHaveProperty('cursor');});
});
