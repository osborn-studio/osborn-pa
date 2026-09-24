import { parseStrict } from '../bridge/json.js';
import { createHmac } from 'node:crypto';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const categories = ['work_focus', 'training_recovery', 'nutrition_metabolic', 'sleep_evening'];
export function fail(code, status = 400) { throw Object.assign(new Error(code), { code, status }); }
const exact = (v, keys) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k)) || keys.some(k => !(k in v))) fail('invalid_input'); };
export const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);
export const digest = (v, secret) => createHmac('sha256', secret).update(canonical(v)).digest('hex');
function dateZone(date, timezone) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail('invalid_date');
  try { if (typeof timezone !== 'string' || timezone.length > 64) fail('invalid_timezone'); return new Intl.DateTimeFormat('en', {timeZone:timezone}).resolvedOptions().timeZone; } catch { fail('invalid_timezone'); }
}
export function validate(v, now = Date.now()) {
  if (v?.schemaVersion !== 2) fail('invalid_version');
  if (v.action === 'state') { exact(v, ['schemaVersion','action']); return v; }
  const common = ['schemaVersion','action','epoch'];
  if (!Number.isSafeInteger(v.epoch) || v.epoch < 1) fail('invalid_epoch');
  if (v.action === 'generate') {
    exact(v, [...common,'generationId','issuedAt','date','timezone']);
    if (!UUID.test(v.generationId)) fail('invalid_generation');
    const at = Date.parse(v.issuedAt);
    if (typeof v.issuedAt !== 'string' || !Number.isFinite(at) || at > now + 60000 || at < now - 86400000) fail('expired_request',410);
    v.timezone=dateZone(v.date,v.timezone);
  } else if (['feedback','read'].includes(v.action)) {
    exact(v, [...common, 'target', ...(v.action === 'feedback' ? ['eventId','expectedRevision',v.target?.kind === 'daily' ? 'choice':'verdict'] : [])]);
    if (v.target?.kind === 'decision') {
      exact(v.target, ['kind','decisionId','category']);
      if (!UUID.test(v.target.decisionId) || !categories.includes(v.target.category)) fail('invalid_target');
    } else if (v.target?.kind === 'daily') {
      exact(v.target,['kind','date','timezone']); v.target.timezone=dateZone(v.target.date,v.target.timezone);
      if (Date.parse(v.target.date)<now-90*86400000 || Date.parse(v.target.date)>now+86400000) fail('expired_target',410);
    } else fail('invalid_target');
    if (v.action === 'feedback' && (!UUID.test(v.eventId) || !Number.isSafeInteger(v.expectedRevision) || v.expectedRevision < 0 || (v.target.kind === 'daily' ? !['useful','not_useful'].includes(v.choice) : !['helpful','not_helpful','executed','skipped'].includes(v.verdict)))) fail('invalid_feedback');
  } else if (v.action === 'clear') { exact(v,[...common,'eventId']); if (!UUID.test(v.eventId)) fail('invalid_event'); }
  else fail('invalid_action');
  return v;
}
export async function readJSON(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') fail('json_required',400);
  const reader=request.body?.getReader(); if (!reader) fail('invalid_input');
  const chunks=[]; let bytes=0,timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('input_timeout'),{code:'input_timeout',status:408})),5000);});
  try { for (;;) { const {done,value}=await Promise.race([reader.read(),deadline]); if(done) break; bytes+=value.length; if(bytes>32768) fail('input_limit',413); chunks.push(value); }
    const buffer=Buffer.concat(chunks); try { return parseStrict(buffer); } catch { fail('invalid_json'); }
  } finally { clearTimeout(timer); reader.cancel().catch(()=>{}); try {reader.releaseLock();} catch {} }
}
