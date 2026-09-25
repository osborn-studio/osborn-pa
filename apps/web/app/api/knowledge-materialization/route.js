import { createMaterializationHandler } from '../lib/knowledge/materialization-http.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
export const runtime='nodejs';
export const maxDuration=15;
export const POST=createMaterializationHandler({
  rpc:(name,params)=>getServiceSupabase().rpc(name,params).abortSignal(AbortSignal.timeout(8000)),
});
