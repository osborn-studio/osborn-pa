import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createDailyLoop} from '../app/api/lib/brain-reading/daily.js';
export async function verifyDailyActions({sql,parallelSql,q,rpc,service,user,other,ledger}){
 const loopRpc=async(u,a,i)=>JSON.parse(await parallelSql(rpc('brain_daily_access',[q(u),q(a),q(JSON.stringify(i))])));
 const loop=createDailyLoop({reading:service,rpc:loopRpc});
 const input={epoch:1,runtime_generation:1};
 let pid;
 for(const role of ['anon','authenticated','service_role']){
  assert.throws(()=>sql(`SET ROLE ${role}; SELECT * FROM brain_reading_private.reading_action`),/permission denied/);
 }
 // Concurrent scheduler/browser invocation claims one lease, stable daily plan.
 const runs=await Promise.all([loop.daily(user,input),loop.daily(user,input)]);
 assert.ok(runs.some(x=>x.run.status==='ready'));
 pid=(await loop.daily(user,input)).run.plan_id;
 assert.equal((await loop.daily(user,input)).run.plan_id,pid);
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.plan WHERE id=${q(pid)}`),'1');
 const midnight=await loop.loop_state(user,input);
 sql(`UPDATE brain_reading_private.daily_run SET day=current_date-1 WHERE user_id=${q(user)}`);
 const finished=await loopRpc(user,'daily_finish',{...input,attempt:midnight.run.attempt,plan_id:pid,status:'ready',error_code:null});
 assert.equal(finished.ok,true,'finish locates original attempt across midnight');
 sql(`UPDATE brain_reading_private.daily_run SET day=current_date WHERE user_id=${q(user)}`);
 for(const role of ['anon','authenticated'])assert.throws(()=>sql(`SET ROLE ${role}; SELECT public.brain_daily_access(${q(user)},'loop_state',${q(JSON.stringify(input))})`),/permission denied/);
 assert.equal((await loopRpc(user,'loop_state',{...input,epoch:2})).code,'EPOCH_STALE');
 assert.equal((await loopRpc(user,'loop_state',{...input,runtime_generation:2})).code,'RUNTIME_STALE');
 // The lease survives process death. An expired lease recovers the same plan.
 sql(`UPDATE brain_reading_private.daily_run SET status='running',started_at=now()-interval '3 minutes' WHERE user_id=${q(user)}`);
 assert.equal((await loop.daily(user,input)).run.status,'ready');
 const failedLoop=createDailyLoop({reading:{...service,plan:async()=>{throw Error('synthetic secret backend');}},rpc:loopRpc});
 assert.equal((await failedLoop.daily(other,input)).run.status,'failed');
 assert.equal((await loop.loop_state(other,input)).run.error_code,'READING_UNAVAILABLE');
 assert.equal((await loop.daily(other,input)).run.status,'ready');
 const p=await service.plan(user,{...input,request_id:pid,budget_minutes:90,include_completed:false,refresh:true});
 const source=p.plan.selected[0];assert.ok(source);
 const draft={operation:'save',...input,action_id:randomUUID(),request_id:randomUUID(),expected_revision:0,plan_id:pid,canonical_id:source.canonical_id,text:'Compare synthetic evidence and write a decision',status:'draft'};
 await service.actions(user,draft);
 const create={...input,draft_id:draft.action_id,expected_revision:1,request_id:randomUUID(),confirmed:true};
 await assert.rejects(loop.action_create(user,create),/ACTION_CONFIRMATION_REQUIRED/);
 await service.actions(user,{...draft,expected_revision:1,request_id:randomUUID(),status:'accepted'});
 create.expected_revision=2;
 await assert.rejects(loop.action_create(user,{...create,confirmed:false}),/INVALID_INPUT/);
 await assert.rejects(loop.action_create(other,create),/ACTION_CONFIRMATION_REQUIRED/);
 const first=await Promise.all([loop.action_create(user,create),loop.action_create(user,{...create,request_id:randomUUID()})]);
 assert.equal(first[0].action_id,first[1].action_id);
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)}`),'1');
 let list=await loop.loop_state(user,input);assert.equal(list.actions.length,1);assert.equal(list.actions[0].result,null);assert.equal(list.actions[0].task_status,'todo');
 const savedRevision=(await service.state(user)).state.profile.revision;
 const complete={...input,action_id:first[0].action_id,expected_revision:0,request_id:randomUUID(),result:'Checked both sources; deferred the decision pending one missing fact.'};
 await loop.action_complete(user,complete);assert.equal((await loop.action_complete(user,complete)).replayed,true);
 await assert.rejects(loop.action_complete(user,{...complete,result:'different'}),/EVENT_CONFLICT/);
 await assert.rejects(loop.action_complete(user,{...complete,request_id:randomUUID()}),/REVISION_CONFLICT/);
 list=await createDailyLoop({reading:service,rpc:loopRpc}).loop_state(user,input);
 assert.equal(list.actions[0].task_status,'done');assert.equal(list.actions[0].result,complete.result);
 assert.equal((await service.state(user)).state.profile.revision,savedRevision,'completion never trains preferences');
 assert.equal((await loop.loop_state(other,input)).actions.length,0);
 sql(`UPDATE saved_urls SET archived_at=now() WHERE id=${q(source.saved_id)}`);
 assert.deepEqual((await loop.loop_state(user,input)).actions,[{id:first[0].action_id,draft_id:draft.action_id,unavailable:true}]);
 await assert.rejects(loop.action_create(user,{...create,request_id:randomUUID()}),/SOURCE_UNAVAILABLE/);
 sql(`UPDATE saved_urls SET archived_at=null WHERE id=${q(source.saved_id)}`);
 // Withdrawing accepted wording withdraws the task and result, not unrelated tasks.
 await service.actions(user,{...draft,expected_revision:2,request_id:randomUUID(),status:'draft'});
 assert.equal((await loop.loop_state(user,input)).actions.length,0);
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)}`),'0');
 await service.actions(user,{...draft,expected_revision:3,request_id:randomUUID(),status:'accepted'});
 const recreated=await loop.action_create(user,{...create,expected_revision:4,request_id:randomUUID()});
 assert.notEqual(recreated.action_id,first[0].action_id);
 await assert.rejects(loop.action_complete(user,complete),/ACTION_GONE/);
 assert.equal((await loop.loop_state(user,input)).actions[0].result,null,'old completion cannot apply to renewed intent');
 const otherState=await service.state(other), oi={epoch:otherState.state.profile.epoch,runtime_generation:otherState.runtime_generation};
 const otherRun=await loop.daily(other,oi), otherPlan=await service.plan(other,{...oi,request_id:otherRun.run.plan_id,budget_minutes:90,include_completed:false,refresh:true});
 const raceDraft={operation:'save',...oi,action_id:randomUUID(),request_id:randomUUID(),expected_revision:0,plan_id:otherPlan.plan.plan_id,canonical_id:otherPlan.plan.selected[0].canonical_id,text:'Synthetic concurrent clear',status:'draft'};
 await service.actions(other,raceDraft);await service.actions(other,{...raceDraft,expected_revision:1,request_id:randomUUID(),status:'accepted'});
 const race=await Promise.allSettled([loop.action_create(other,{...oi,draft_id:raceDraft.action_id,expected_revision:2,request_id:randomUUID(),confirmed:true}),service.clear(other,{...oi,event_id:randomUUID(),expected_revision:otherState.state.profile.revision})]);
 assert.equal(race[1].status,'fulfilled');
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(other)}`),'0','clear/create race cannot resurrect an execution');
 // Keep this row for the harness's real pg_dump -> clear -> restore reconciliation.
 console.log('PASS: daily lease/replay, explicit confirmed execution task, duplicate prevention, result CAS, restart, source revocation, withdrawal');
 return loop;
}
