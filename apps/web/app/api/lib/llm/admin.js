import { LLMError } from './errors.js';
import { PROVIDERS, providerKey } from './providers.js';
import { TASKS } from './tasks.js';
import { validateConfig } from './validate.js';
import { invalidateConfigCache } from './config.js';
import { usageRecorder, costMicroCny } from './usage.js';
import { listModels as defaultListModels } from './models-list.js';
import { isOwnerUser } from '../auth/owner-integration.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' } });
const fail = (code, status) => Object.assign(new Error(code), { status });
async function readJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail('JSON_REQUIRED', 415);
  const reader = request.body?.getReader(); if (!reader) throw fail('INVALID_INPUT', 422);
  const parts = []; let size = 0, timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(fail('INPUT_TIMEOUT', 408)), 5000); });
  try {
    for (;;) { const { done, value } = await Promise.race([reader.read(), deadline]); if (done) break; size += value.length; if (size > 65536) throw fail('INPUT_LIMIT', 413); parts.push(Buffer.from(value)); }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch (e) { if (e.status) throw e; throw fail('INVALID_INPUT', 422); }
  finally { clearTimeout(timer); reader.cancel().catch(() => {}); }
}
export function changedPaths(a, b, base = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return [base];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changedPaths(a[k], b[k], base ? `${base}.${k}` : k));
}
const rpcData = async (sb, name, args) => { const { data, error } = await sb.rpc(name, args); if (error) throw fail('LLM_ADMIN_UNAVAILABLE', 503); return data; };
// Design §11: verified owner browser session only; same-origin; bounded input.
export function createLlmAdminHandler({ env, authenticate, supabase, testModel, listModels = defaultListModels }) {
  return async request => {
    try {
      const config = env();
      const origin = request.headers.get('origin');
      if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) throw fail('ORIGIN_REJECTED', 403);
      const identity = await authenticate(request);
      // Owner rule shared with the directory, the page and the AppShell capability (hub design 2026-10-18 §5):
      // isOwnerUser trims and canonicalises both sides, so an env value with whitespace or upper case still matches only the owner.
      if (!UUID.test(identity?.userId || '') || identity.source !== 'session' || !isOwnerUser(identity.userId, config)) throw fail('SESSION_REQUIRED', 403);
      const input = await readJson(request);
      const sb = supabase();
      switch (input?.action) {
        case 'load': {
          const current = await rpcData(sb, 'llm_config_current');
          const providers = Object.entries(PROVIDERS).map(([id, p]) => { const k = providerKey(id, config); return { id, label: p.label, region: p.region, protocol: p.protocol, base: p.base, key_names: [...p.keys], key_in_use: k?.name ?? null, configured: !!k }; });
          // Read-only: the model the cloud Brain worker reported (switched on the Brain host, item 10).
          let brain = null;
          try {
            const { data, error } = await sb.rpc('brain_machine_model', { p_user: identity.userId, p_action: 'get', p_input: {} });
            if (!error && data?.ok === true) brain = { model: data.model, reported: data.reported === true, reported_at: data.reported_at ?? null };
          } catch { brain = null; }
          return reply({ ok: true, version: current.version, config: current.config, providers, tasks: TASKS, brain });
        }
        case 'save': case 'restore': {
          if (!Number.isSafeInteger(input.expected_version) || (input.note != null && (typeof input.note !== 'string' || input.note.length > 500))) throw fail('INVALID_INPUT', 422);
          let next = input.config;
          if (input.action === 'restore') {
            if (!Number.isSafeInteger(input.from_version)) throw fail('INVALID_INPUT', 422);
            const history = await rpcData(sb, 'llm_config_history', { p_limit: 50 });
            next = history.find(h => h.version === input.from_version)?.config;
            if (!next) throw fail('LLM_VERSION_NOT_FOUND', 404);
          }
          let valid;
          try { valid = validateConfig(next); } catch (e) { if (e instanceof LLMError) return reply({ ok: false, code: e.code, details: e.details }, 422); throw e; }
          const current = await rpcData(sb, 'llm_config_current');
          const changed = changedPaths(current.config, valid).slice(0, 200);
          const note = input.action === 'restore' ? `restore v${input.from_version}${input.note ? `: ${input.note}` : ''}` : (input.note || null);
          const saved = await rpcData(sb, 'llm_config_save', { p_actor: identity.userId, p_expected: input.expected_version, p_config: valid, p_note: note, p_summary: { changed } });
          if (!saved.ok) return reply(saved, 409);
          invalidateConfigCache();
          return reply(saved);
        }
        case 'history': return reply({ ok: true, versions: await rpcData(sb, 'llm_config_history', { p_limit: 50 }) });
        case 'usage': {
          if (![1, 7, 30].includes(input.days)) throw fail('INVALID_INPUT', 422);
          return reply({ ok: true, ...(await rpcData(sb, 'llm_usage_summary', { p_days: input.days })) });
        }
        case 'list_models': {
          // Read-only, unbilled; the lister resolves the bound key itself and returns no secrets (design 2026-10-18 §5).
          if (typeof input.provider_id !== 'string' || !Object.hasOwn(PROVIDERS, input.provider_id)) throw fail('INVALID_INPUT', 422);
          return reply(await listModels(input.provider_id, { env: config, force: input.force === true }));
        }
        case 'test': {
          if (typeof input.model_id !== 'string' || input.model_id.length > 140 || !Number.isSafeInteger(input.expected_version)) throw fail('INVALID_INPUT', 422);
          // The test runs against the database snapshot the page is looking at — never a per-instance
          // cache that may predate the save (design 2026-10-18 §3②).
          const current = await rpcData(sb, 'llm_config_current');
          if (current.version !== input.expected_version) return reply({ ok: false, code: 'LLM_CONFIG_CONFLICT', config_version: current.version }, 409);
          const snapshot = { version: current.version, config: validateConfig(current.config) };
          const reserved = await rpcData(sb, 'llm_test_reserve', { p_actor: identity.userId });
          if (!reserved.ok) return reply(reserved, 429);
          const started = Date.now();
          try {
            const r = await testModel(input.model_id, usageRecorder(), request.signal, identity.userId, snapshot);
            const price = snapshot.config.models[input.model_id]?.price;
            const cost = price ? costMicroCny({ input: r.usage?.input ?? null, output: r.usage?.output ?? null }, price.input, price.output) : null;
            return reply({ ok: true, config_version: snapshot.version, tests_remaining: reserved.remaining ?? null, tests_limit: reserved.limit ?? null, provider: r.provider, model: r.model, response_model: r.response_model ?? null, latency_ms: Date.now() - started, usage: r.usage, cost_micro_cny: cost, text: r.text.slice(0, 40) });
          } catch (e) {
            const lastCode = /^LLM_[A-Z0-9_]{1,40}$/.test(e.lastCode || '') ? e.lastCode : null;
            const body = { ok: false, code: e.code || 'LLM_FAILED', class: e.cls || null, last_code: lastCode, latency_ms: Date.now() - started, config_version: snapshot.version, tests_remaining: reserved.remaining ?? null, tests_limit: reserved.limit ?? null };
            // Only a name mismatch discloses the (format-checked) echoed model name, so the page can offer to adopt it.
            if (lastCode === 'LLM_MODEL_MISMATCH') body.response_model = typeof e.responseModel === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(e.responseModel) ? e.responseModel : null;
            return reply(body, 502);
          }
        }
        default: throw fail('INVALID_INPUT', 422);
      }
    } catch (error) {
      return reply({ ok: false, code: error.status ? error.message : 'LLM_ADMIN_UNAVAILABLE' }, error.status || 503);
    }
  };
}
