import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({user:'11111111-1111-4111-8111-111111111111',rpc:vi.fn(),legacy:vi.fn(),activity:vi.fn(),auth:true}));
vi.mock('../app/api/lib/auth/integration-auth.js',()=>({privilegedAuth:async()=>state.auth}));
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveAuthorizedUser:async()=>({userId:state.user}),resolveUserIdOrOwner:async()=>({userId:state.user}),buildScope:({userId})=>({userId,scopeReads:true})}));
vi.mock('../app/api/lib/repositories/activity-supabase.js',()=>({createActivityRepository:()=>({append:state.activity})}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>{
 const q={update:()=>q,eq:()=>q,select:()=>q,maybeSingle:()=>state.legacy()};
 return {getServiceSupabase:()=>({rpc:state.rpc}),getSupabase:()=>({from:()=>q}),applyReadScope:q=>q};
});
import { PATCH } from '../app/api/knowledge-read/route.js';
import { sample } from '../scripts/bridge/fixture.js';
const id='44444444-4444-4444-8444-444444444444',event_id='66666666-6666-4666-8666-666666666666';
function event(){const a=sample();return {schema_name:'feedback-envelope',schema_version:'1.0',event_id,producer:'pa',owner_scope:a.scope,actor_ref:a.scope.user_id,source_ref:a.record.source_ref,pa_item_id:id,event_type:'knowledge.read',semantic_version:'1.0',origin:'pa_reader',plan_id:null,state_after:{read_at:a.now.toISOString(),starred_at:null,archived_at:null,withdrawn_at:null,scope_revoked:false,rights_policy_ref:null},state_revision:1,occurred_at:a.now.toISOString(),received_at:a.now.toISOString(),producer_sequence:1,idempotency_key:event_id,history_completeness:'partial'};}
const request=body=>new Request('http://localhost/api/knowledge-read',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
beforeEach(()=>{state.user='11111111-1111-4111-8111-111111111111';state.auth=true;state.rpc.mockReset();state.legacy.mockReset().mockResolvedValue({data:{id,channel:'web'},error:null});state.activity.mockReset().mockResolvedValue({});state.rpc.mockImplementation(async name=>name==='pa_bridge_ready'?{data:{ready:true,version:'1.0'}}:{data:{status:'accepted',event:event()}});});
afterEach(()=>vi.unstubAllEnvs());
describe('existing PATCH reliable/legacy flag matrix',()=>{
 it.each(['on','off'])('legacy client with flag %s reports unknown coverage',async flag=>{vi.stubEnv('PA_BRIDGE_ENABLED',flag);const r=await PATCH(request({id,status:'read'}));expect(r.status).toBe(200);expect((await r.json()).history_completeness).toBe('unknown');expect(state.rpc).not.toHaveBeenCalled();});
 it('routes modern reader action through the installed transaction RPC',async()=>{vi.stubEnv('PA_BRIDGE_ENABLED','on');const r=await PATCH(request({id,status:'read',event_id,expected_revision:0}));expect(r.status).toBe(200);expect(state.rpc).toHaveBeenCalledWith('pa_bridge_event',expect.objectContaining({p_user:state.user,p_saved:id,p_event:event_id,p_expected:0}));expect(state.legacy).not.toHaveBeenCalled();expect((await r.json()).delivery).toBe('outbox_pending');});
 it('modern client with disabled flag blocks instead of silently downgrading',async()=>{vi.stubEnv('PA_BRIDGE_ENABLED','off');const r=await PATCH(request({id,status:'read',event_id,expected_revision:0}));expect(r.status).toBe(503);expect(state.legacy).not.toHaveBeenCalled();});
 it('missing migration and RPC failure cannot report handoff success',async()=>{vi.stubEnv('PA_BRIDGE_ENABLED','on');state.rpc.mockResolvedValue({error:{message:'missing RPC'}});const r=await PATCH(request({id,status:'read',event_id,expected_revision:0}));expect(r.status).toBe(503);expect((await r.json()).delivery).toBe('not_confirmed');expect(state.legacy).not.toHaveBeenCalled();});
 it.each(['revision_conflict','idempotency_conflict'])('returns 409 for %s',async code=>{vi.stubEnv('PA_BRIDGE_ENABLED','on');state.rpc.mockImplementation(async name=>name==='pa_bridge_ready'?{data:{ready:true,version:'1.0'}}:{error:{message:code}});expect((await PATCH(request({id,status:'read',event_id,expected_revision:0}))).status).toBe(409);});
 it('rejects modern requests with unresolved owner and invalid IDs',async()=>{vi.stubEnv('PA_BRIDGE_ENABLED','on');state.user=null;expect((await PATCH(request({id,status:'read',event_id,expected_revision:0}))).status).toBe(401);expect(state.rpc).not.toHaveBeenCalled();});
 it('does not fabricate reliable history when legacy activity append fails',async()=>{state.activity.mockRejectedValue(new Error('missing activity table'));const r=await PATCH(request({id,status:'archive'}));expect(r.status).toBe(200);expect((await r.json()).delivery).toBe('legacy_untracked');});
});
