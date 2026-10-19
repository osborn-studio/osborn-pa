#!/usr/bin/env node
// Regenerates data/models.json from a models.dev `api.json` snapshot ⊕ data/models.overrides.json
// (design 2026-10-18-llm-registry-l0 §4). Input is untrusted: whitelisted fields, regex-checked ids,
// range-checked numbers; nothing is clamped silently; an orphan partial override aborts generation.
//
//   node scripts/sync-models.mjs --from /path/api.json --usd-cny 7.1 [--date YYYY-MM-DD] [--out data/models.json]
//   node scripts/sync-models.mjs --fetch --usd-cny 7.1
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { NON_CHAT } from '../src/model-filter.js';
import providersDoc from '../data/providers.json' with { type: 'json' };
import overridesDoc from '../data/models.overrides.json' with { type: 'json' };

export const SOURCE = 'https://models.dev/api.json';
export const GENERATOR = 'packages/llm-registry/scripts/sync-models.mjs';
export const MAX_PER_PROVIDER = 120;
const OPENROUTER_PREFIXES = ['deepseek/', 'anthropic/', 'google/', 'openai/', 'moonshotai/', 'qwen/', 'z-ai/', 'minimax/'];
const ID = /^[A-Za-z0-9._:/-]{1,100}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONTEXT = [1024, 10_000_000], OUTPUT = [1, 1_000_000], PRICE_MAX = 1_000_000_000_000;
const COMPLETE = ['context', 'output', 'structured_output', 'reasoning'];
const OVERRIDABLE = new Set([...COMPLETE, 'price_cny_micro', 'response_model', 'response_model_verified_at', 'hint_zh', 'capabilities', 'release_date']);

const clamp = (v, [lo, hi], warn) => { if (!Number.isSafeInteger(v) || v < lo) return null; if (v > hi) { warn(); return hi; } return v; };
export const toMicroCny = (usd, rate) => { const m = Math.round(usd * rate * 1e6); return Number.isSafeInteger(m) && m >= 0 && m <= PRICE_MAX ? m : null; };
function cost(c, usdCny) {
  if (!c || typeof c !== 'object') return null;
  const vals = [c.input, c.output];
  if (!vals.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null;
  if (!vals.every(v => toMicroCny(v, usdCny) !== null)) return undefined;
  return { input: c.input, output: c.output };
}
const blank = () => ({ source: 'models.dev', context: null, output: null, structured_output: false, reasoning: false, cost_usd: null, release_date: null, price_cny_micro: null, response_model: null, response_model_verified_at: null, hint_zh: null });

export function buildModels(api, { providers = providersDoc, overrides = overridesDoc, usdCny, fetchedAt, source = SOURCE } = {}) {
  if (typeof usdCny !== 'number' || !Number.isFinite(usdCny) || usdCny <= 0 || usdCny >= 100) throw new Error('usd_cny must be a finite number in (0, 100)');
  if (!DATE.test(fetchedAt || '')) throw new Error('fetchedAt must be YYYY-MM-DD');
  if (!api || typeof api !== 'object') throw new Error('api.json must be an object');
  const warnings = [], out = {};
  const providerIds = new Set(providers.providers.map(p => p.id));
  for (const pid of Object.keys(overrides.overrides || {})) if (!providerIds.has(pid)) throw new Error(`overrides name unknown provider ${pid}`);
  for (const p of providers.providers) {
    const pid = p.id, sourceId = p.sources?.modelsdev;
    const kept = new Map();
    const upstream = sourceId ? api[sourceId]?.models : null;
    if (sourceId && (!upstream || typeof upstream !== 'object')) warnings.push(`${pid}: models.dev provider ${sourceId} missing`);
    for (const [id, m] of Object.entries(upstream || {})) {
      const warn = what => warnings.push(`${pid}:${id}: ${what}`);
      if (!ID.test(id) || !m || typeof m !== 'object' || NON_CHAT.test(id)) continue;
      // A chat model reads and writes text; image-only input (OCR) or non-text output is not one.
      if (!Array.isArray(m.modalities?.output) || !m.modalities.output.includes('text') || !Array.isArray(m.modalities?.input) || !m.modalities.input.includes('text')) continue;
      if (pid === 'openrouter' && (!OPENROUTER_PREFIXES.some(x => id.startsWith(x)) || /:(free|nitro|floor)$/.test(id))) continue;
      const context = clamp(m.limit?.context, CONTEXT, () => warn('context clamped to 10000000'));
      const output = clamp(m.limit?.output, OUTPUT, () => warn('output clamped to 1000000'));
      if (context === null || output === null) { warn('missing or invalid limit, dropped'); continue; }
      let cost_usd = cost(m.cost, usdCny);
      if (cost_usd === undefined) { warn('price not convertible to a valid micro-yuan integer, left empty'); cost_usd = null; }
      kept.set(id, { ...blank(), context, output, structured_output: m.structured_output === true,
        reasoning: m.reasoning === true || (typeof m.reasoning === 'object' && m.reasoning?.supported === true), cost_usd,
        release_date: typeof m.release_date === 'string' && DATE.test(m.release_date) ? m.release_date : null });
    }
    if (kept.size > MAX_PER_PROVIDER) {
      const sorted = [...kept.entries()].sort((a, b) => (b[1].release_date || '').localeCompare(a[1].release_date || '') || a[0].localeCompare(b[0]));
      warnings.push(`${pid}: ${kept.size} chat models, keeping the ${MAX_PER_PROVIDER} newest`);
      kept.clear(); for (const [id, v] of sorted.slice(0, MAX_PER_PROVIDER)) kept.set(id, v);
    }
    for (const [id, o] of Object.entries(overrides.overrides?.[pid] || {})) {
      if (!ID.test(id)) throw new Error(`override ${pid}:${id}: invalid id`);
      for (const k of Object.keys(o)) if (!OVERRIDABLE.has(k)) throw new Error(`override ${pid}:${id}: field ${k} is not overridable`);
      if ('release_date' in o && o.release_date !== null && !(typeof o.release_date === 'string' && DATE.test(o.release_date))) throw new Error(`override ${pid}:${id}: release_date must be YYYY-MM-DD or null`);
      const complete = COMPLETE.every(k => k in o);
      const base = kept.get(id);
      if (!base && !complete) throw new Error(`override ${pid}:${id} is partial but models.dev has no such model (removed, or cut by the ${MAX_PER_PROVIDER} cap): complete it or delete it`);
      kept.set(id, { ...(base || { ...blank(), source: 'override' }), ...o });
    }
    const sortedIds = [...kept.keys()].sort();
    if (sortedIds.length) out[pid] = Object.fromEntries(sortedIds.map(id => [id, kept.get(id)]));
  }
  const data = { schema: 'osborn-llm-registry/models@1', meta: { source, fetched_at: fetchedAt, usd_cny: usdCny, generator: GENERATOR }, providers: Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b))) };
  return { data, warnings };
}
export const renderJson = data => JSON.stringify(data, null, 1) + '\n';

async function main(argv) {
  const arg = n => { const i = argv.indexOf(n); return i === -1 ? null : argv[i + 1] ?? ''; };
  const out = arg('--out') || new URL('../data/models.json', import.meta.url).pathname;
  let text;
  if (argv.includes('--fetch')) {
    const r = await fetch(SOURCE, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`fetch ${SOURCE}: HTTP ${r.status}`);
    text = await r.text();
  } else { const from = arg('--from'); if (!from) throw new Error('--from <api.json> or --fetch is required'); text = readFileSync(from, 'utf8'); }
  if (text.length > 64 * 1024 * 1024) throw new Error('api.json larger than 64 MB');
  const { data, warnings } = buildModels(JSON.parse(text), { usdCny: Number(arg('--usd-cny')), fetchedAt: arg('--date') || new Date().toISOString().slice(0, 10) });
  for (const w of warnings) console.warn('warn:', w);
  writeFileSync(out, renderJson(data));
  const n = Object.values(data.providers).reduce((s, p) => s + Object.keys(p).length, 0);
  console.log(`wrote ${out}: ${Object.keys(data.providers).length} providers, ${n} models, ${warnings.length} warnings`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
