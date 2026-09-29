import {cronAuth} from '../../lib/notion.js';
import {getServiceSupabase} from '../../lib/knowledge/supabase.js';
export async function GET(request) {
 if(!cronAuth(request)) return Response.json({error:'unauthorized'},{status:401});
 try {
  const results=await Promise.allSettled(['pa_lh_prune','brain_learning_prune','llm_usage_retention'].map(name=>getServiceSupabase().rpc(name)));
  const states=results.map(r=>r.status==='fulfilled'&&!r.value.error&&r.value.data?.ok?'ok':'failed');
  return Response.json({lh:states[0],learning:states[1],llm:states[2]},{status:states.every(s=>s==='ok')?200:503,headers:{'Cache-Control':'no-store'}});
 } catch {return Response.json({error:'retention_unavailable'},{status:503});}
}
