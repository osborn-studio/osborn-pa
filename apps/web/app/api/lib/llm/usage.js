// 'next/server.js' (explicit extension) so plain-Node scripts such as test-knowledge-digest-db.mjs
// can import modules that depend on this one; Next resolves it identically.
import { after } from 'next/server.js';
async function defaultSink(rows) {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  const { error } = await getServiceSupabase().rpc('llm_usage_record', { p_rows: rows });
  if (error) throw new Error('LLM_USAGE_WRITE_FAILED');
}
function defaultSchedule(fn) { try { after(fn); } catch { void fn(); } }
let sink = defaultSink, schedule = defaultSchedule;
export function __setUsageSinkForTests(s, sch) { sink = s || defaultSink; schedule = sch || defaultSchedule; }
// Prices are micro-CNY per million tokens. Unknown tokens or prices give NULL, never 0.
export function costMicroCny(tokens, priceIn, priceOut) {
  if (tokens.input == null || tokens.output == null || priceIn == null || priceOut == null) return null;
  return Math.round((tokens.input * priceIn + tokens.output * priceOut) / 1_000_000);
}
// One recorder per request: every attempt is buffered and written once, after the response
// (including streamed responses). Write failures are logged without content and never surface.
export function usageRecorder() {
  const rows = [];
  let scheduled = false;
  return {
    add(row) {
      if (rows.length < 64) rows.push(row);
      if (scheduled) return;
      scheduled = true;
      schedule(async () => {
        try { while (rows.length) await sink(rows.splice(0)); }
        catch { console.error('[llm.usage] write failed'); }
        finally { scheduled = false; }
      });
    },
  };
}
