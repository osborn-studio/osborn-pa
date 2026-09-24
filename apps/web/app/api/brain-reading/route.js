import {createHandler} from '../lib/brain-reading/http.js';
import {createService} from '../lib/brain-reading/service.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const runtime='nodejs';
export const maxDuration=30;
export const POST=createHandler({env:()=>process.env,authenticate:request=>resolveAuthorizedUser(request,{integrationToken:null}),service:()=>createService({ledger:deletionLedger(process.env),rpc:async(user,action,input)=>{
 const {data,error}=await getServiceSupabase().rpc('brain_reading_access',{p_user:user,p_action:action,p_input:input});
 if(error)throw Object.assign(new Error('READING_UNAVAILABLE'),{code:'READING_UNAVAILABLE',status:503});return data;
}})});
