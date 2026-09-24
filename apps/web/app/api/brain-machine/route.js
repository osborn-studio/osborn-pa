import {createHandler} from '../lib/brain-cloud/http.js';
import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const maxDuration=15;
export const POST=createHandler({env:()=>process.env,authenticate:resolveAuthorizedUser,supabase:getServiceSupabase});
