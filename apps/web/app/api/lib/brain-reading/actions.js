import {exact,uuid,fail} from './state.js';
export function validateAction(v){
 if(!v||typeof v!=='object'||Array.isArray(v))fail('INVALID_INPUT',422);
 const base=['operation','epoch','runtime_generation'];
 exact(v,v.operation==='list'?base:v.operation==='delete'?[...base,'action_id','request_id','expected_revision']:[...base,'action_id','request_id','expected_revision','plan_id','canonical_id','text','status']);
 if(!Number.isSafeInteger(v.epoch)||v.epoch<1||!Number.isSafeInteger(v.runtime_generation)||v.runtime_generation<1)fail('INVALID_INPUT',422);
 if(v.operation==='list')return;
 if(v.operation==='delete'){if(!uuid(v.action_id)||!uuid(v.request_id)||!Number.isSafeInteger(v.expected_revision)||v.expected_revision<1)fail('INVALID_INPUT',422);return;}
 if(v.operation!=='save'||![v.action_id,v.request_id,v.plan_id,v.canonical_id].every(uuid)||!Number.isSafeInteger(v.expected_revision)||v.expected_revision<0||typeof v.text!=='string'||!v.text.trim()||[...v.text].length>2000||!v.text.isWellFormed()||v.text.includes('\0')||!['draft','accepted','dismissed'].includes(v.status))fail('INVALID_INPUT',422);
}
