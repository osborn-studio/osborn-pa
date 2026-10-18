// Schema validation for the registry documents. ajv is an optional peer (tests and scripts only);
// runtime consumers import the JSON directly.
import providersSchema from '../schema/providers.schema.json' with { type: 'json' };
import modelsSchema from '../schema/models.schema.json' with { type: 'json' };
let ajvPromise = null;
async function ajv() {
  if (!ajvPromise) ajvPromise = import('ajv/dist/2020.js').then(m => { const Ajv = m.default?.default || m.default || m.Ajv2020; return new Ajv({ allErrors: true, strict: true, allowUnionTypes: true }); });
  return ajvPromise;
}
const formatOk = { uri: v => /^https:\/\/[^\s]+$/.test(v) };
async function compile(schema) {
  const a = await ajv();
  for (const [name, fn] of Object.entries(formatOk)) if (!a.formats[name]) a.addFormat(name, fn);
  return a.compile(schema);
}
const errorsOf = (fn) => (fn.errors || []).map(e => `${e.instancePath || '/'} ${e.message}`);
export async function validateProvidersAsync(doc) { const fn = await compile(providersSchema); const errors = [...(fn(doc) ? [] : errorsOf(fn)), ...semanticProviderErrors(doc)]; return { ok: errors.length === 0, errors }; }
export async function validateModelsAsync(doc) { const fn = await compile(modelsSchema); return fn(doc) ? { ok: true, errors: [] } : { ok: false, errors: errorsOf(fn) }; }
// Synchronous variants for tests: ajv must already be importable (apps/web has it).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
function ajvSync() { const m = require('ajv/dist/2020.js'); const Ajv = m.default || m.Ajv2020 || m; const a = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true }); for (const [n, f] of Object.entries(formatOk)) a.addFormat(n, f); return a; }
// Cross-field rules JSON Schema cannot express.
export function semanticProviderErrors(doc) {
  const errors = [], ids = new Set(), aliases = new Map();
  for (const p of doc.providers || []) {
    if (ids.has(p.id)) errors.push(`/providers duplicate id ${p.id}`); ids.add(p.id);
    if (!p.endpoints || !(p.default_endpoint in p.endpoints)) errors.push(`/providers/${p.id}/default_endpoint not in endpoints`);
    for (const t of Object.keys(p.endpoints || {})) if (!doc.endpoint_types?.includes(t)) errors.push(`/providers/${p.id}/endpoints/${t} not in endpoint_types`);
    for (const [ns, v] of Object.entries(p.aliases || {})) { const k = `${ns}:${v}`; if (aliases.has(k)) errors.push(`/providers/${p.id}/aliases/${ns} '${v}' also used by ${aliases.get(k)}`); aliases.set(k, p.id); }
    if (p.secret && p.secret.required && p.auth?.type === 'api-key' && p.region !== 'local' && p.secret.env.length === 0) errors.push(`/providers/${p.id}/secret/env empty but required`);
    if (p.region === 'local') { for (const e of Object.values(p.endpoints || {})) if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(e.base_url)) errors.push(`/providers/${p.id} local provider must use a loopback base_url`); }
    else for (const e of Object.values(p.endpoints || {})) if (!e.base_url?.startsWith('https://')) errors.push(`/providers/${p.id} non-local provider must use https`);
  }
  return errors;
}
export function validateProviders(doc) { const fn = ajvSync().compile(providersSchema); const errors = [...(fn(doc) ? [] : errorsOf(fn)), ...semanticProviderErrors(doc)]; return { ok: errors.length === 0, errors }; }
export function validateModels(doc) { const fn = ajvSync().compile(modelsSchema); return fn(doc) ? { ok: true, errors: [] } : { ok: false, errors: errorsOf(fn) }; }
/**
 * "Old reader": a consumer that only knows baseline-v1 fields and enum values. It must accept the current
 * data: unknown fields are ignored, unknown enum values are reported (not fatal) so a producer can see
 * what an un-upgraded Swift/Python client would treat as unsupported.
 */
export function oldReaderCheck(doc, baseline) {
  const unknown = [];
  for (const f of baseline.fields.root) if (!(f in doc)) return { ok: false, unknown, missing: `root.${f}` };
  for (const p of doc.providers) {
    for (const f of baseline.fields.provider) if (!(f in p)) return { ok: false, unknown, missing: `${p.id}.${f}` };
    if (!baseline.enums.region.includes(p.region)) unknown.push(`${p.id}.region=${p.region}`);
    if (!baseline.enums.status.includes(p.status)) unknown.push(`${p.id}.status=${p.status}`);
    if (!baseline.enums.auth_type.includes(p.auth.type)) unknown.push(`${p.id}.auth.type=${p.auth.type}`);
    for (const [t, e] of Object.entries(p.endpoints)) {
      if (!baseline.enums.endpoint_types.includes(t)) unknown.push(`${p.id}.endpoints.${t}`);
      for (const f of baseline.fields.endpoint) if (!(f in e)) return { ok: false, unknown, missing: `${p.id}.${t}.${f}` };
    }
    if (!(p.default_endpoint in p.endpoints)) return { ok: false, unknown, missing: `${p.id}.default_endpoint` };
  }
  return { ok: true, unknown };
}
