import {createHandler} from '../lib/brain-cloud/http.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const maxDuration=15;
export const POST=createHandler({worker:true,env:()=>process.env,supabase:getServiceSupabase});
