import { buildCloudSafeDecisionV2 } from '../../../../lib/life-horizon-v2-adapter.js';
import { categories, digest, fail } from './protocol.js';
// No raw health input, recommendation prose, or arbitrary note is persisted.
// This first server generation contract accepts date/timezone only; observations
// remain unavailable until an explicitly validated summary adapter is supplied.
export function createLifeHorizonService({rpc, ledger, secret, keyVersion}) {
  async function call(user, action, input) {
    const r = await rpc(user,action,{...input,runtime_generation:ledger.generation});
    if(!r?.ok) fail(r?.code || 'feedback_unavailable', { revision_conflict:409,event_conflict:409,expired_target:410,epoch_stale:410,target_denied:403 }[r?.code] || 503);
    return r;
  }
  return async (user,v) => {
    let epoch=await ledger.latest(user);
    await call(user,'restore',{epoch});
    await call(user,'prune',{});
    let state=await call(user,'state',{});
    if(state.clearing){await ledger.advance(user,epoch+1,state.clearing);epoch++;await call(user,'restore',{epoch});state=await call(user,'state',{});}
    if(v.action === 'state') return state;
    if(v.action === 'clear'){const receipt=await call(user,'clear_receipt',v);if(receipt.cleared)return receipt;}
    if(v.epoch !== epoch) fail('epoch_stale',410);
    if(v.action === 'clear') {
      const pending=await call(user,'clear_begin',v);
      await ledger.advance(user,epoch+1,pending.eventId);
      await call(user,'restore',{epoch:epoch+1});
      return call(user,'clear_receipt',{...v,eventId:pending.eventId});
    }
    if(v.action === 'generate') {
      const r=await call(user,'generate',{...v,digest:digest({purpose:'lh-generation/2',request:v},secret),keyVersion,categories});
      const summary=buildCloudSafeDecisionV2({date:v.date,timezone:v.timezone,now:r.generatedAt});
      return {...summary,schemaVersion:2,status:'persisted',epoch,generatedAt:r.generatedAt,
        decisions:summary.decisions.map(d=>({...d,decisionId:r.decisions.find(x=>x.category===d.category)?.decisionId}))};
    }
    return call(user,v.action,v);
  };
}
