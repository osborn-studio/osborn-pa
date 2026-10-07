import {createHandler} from '../lib/brain-reading/http.js';
import {readingRuntime} from '../lib/brain-reading/runtime.js';
import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {attachMachineBadges} from '../lib/brain-cloud/list-badges.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
// Planned articles carry saved_id; badges are keyed by it (display only).
const machineBadges=async(userId,selected)=>(await attachMachineBadges(selected.map(x=>({...x,id:x.saved_id})),{getDb:()=>getServiceSupabase(),userId})).map(({id,...x})=>x);
export const runtime='nodejs';
export const maxDuration=30;
export const POST=createHandler({env:()=>process.env,authenticate:request=>resolveAuthorizedUser(request,{integrationToken:null}),service:()=>readingRuntime(),machineBadges});
