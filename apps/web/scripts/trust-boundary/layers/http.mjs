// HTTP layer (design §3.6 "HTTP 层"): every app/api/**/route.js method is driven through its real
// handler with (a) B's session and A's identifiers, (b) no session and A's identifiers, and (c) B's
// own identifiers as a positive control where the catalog defines one. Outcomes per case:
//   refused   401/403/404/409/410/429 (400/405/415/422 are validation or routing answers: inconclusive)
//   empty     2xx/3xx and none of A's markers in the response
//   leak      a body containing one of A's markers, or a 2xx/3xx carrying one of A's object ids the request did not supply
//   mutated   A's row counts/content hashes changed (any status)
//   external  B's request tried to reach a non-loopback host (Notion, LLM, KV ...)
//   error     5xx, thrown, timed out, unreadable body, or 400/405/415/422 (the request never reached the data layer)
// A marker in any response body is a leak whatever the status; refusal is judged only on marker-free bodies.
//   control_ok / control_failed for positive controls.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { installModuleHooks } from '../lib/hooks.mjs';
import { currentStore, installOutboundGuard, withPrincipal } from '../lib/context.mjs';
import { enumerateRoutes } from '../lib/enumerate.mjs';
import { snapshotOwner, snapshotDiff, q } from '../lib/pg.mjs';
import { containsMarker, identifiersOf, markersOf } from '../lib/fixtures.mjs';
import { defaultRequest, OVERRIDES, AGENT_PROBES, NOTES, RUN_LAST } from '../http-cases.mjs';
import { materialize } from '../lib/template.mjs';

const CASE_TIMEOUT_MS = 20_000;
const BODY_LIMIT = 160;

/** Environment the route modules see: local Supabase, A as owner, B allow-listed everywhere a flag exists. */
export function routeEnvironment({ supabase, A, B }) {
  const both = `${A.id},${B.id}`;
  const publicInbox = `synthetic-public-inbox-${randomUUID()}`; // NEXT_PUBLIC_INBOX_TOKEN === INBOX_TOKEN in production
  return {
    NODE_ENV: 'test', SUPABASE_URL: supabase.url, NEXT_PUBLIC_SUPABASE_URL: supabase.url, SUPABASE_ANON_KEY: supabase.anonKey, NEXT_PUBLIC_SUPABASE_ANON_KEY: supabase.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: supabase.serviceKey, OWNER_USER_ID: A.id, MULTI_TENANT_READS: 'on',
    INTEGRATION_TOKEN: `synthetic-integration-${randomUUID()}`, INBOX_TOKEN: publicInbox, NEXT_PUBLIC_INBOX_TOKEN: publicInbox,
    CRON_SECRET: `synthetic-cron-${randomUUID()}`, IMA_CONNECTOR_TOKEN: `synthetic-ima-${randomUUID()}`, STRATEGIC_RADAR_TOKEN: `synthetic-radar-${randomUUID()}`,
    CALENDAR_FEED_TOKEN: `synthetic-calendar-${randomUUID()}`, TELEGRAM_WEBHOOK_SECRET: `synthetic-telegram-${randomUUID()}`,
    KNOWLEDGE_READER_V2: 'allowlist', KNOWLEDGE_READER_ALLOWLIST: both, KNOWLEDGE_CAPTURE_V2: 'allowlist', KNOWLEDGE_CAPTURE_ALLOWLIST: both,
    KNOWLEDGE_LEGACY_INGEST_V2: 'allowlist', KNOWLEDGE_SOURCE_SETTINGS: 'allowlist', KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST: both,
    LIFE_COMPLETION_COMMANDS: 'allowlist', LIFE_COMPLETION_COMMANDS_ALLOWLIST: both, KNOWLEDGE_GRAIN_JOBS: 'on',
    BRAIN_MACHINE_ENABLED: 'allowlist', BRAIN_READING_ENABLED: 'allowlist', BRAIN_DAILY_LOOP_ENABLED: 'allowlist', BRAIN_DAILY_AUTOMATION: 'allowlist',
    BRAIN_AUTO_ANALYSIS: 'allowlist', BRAIN_POLICY_CONTROL_ENABLED: 'allowlist', BRAIN_JEV_GRANTS_ENABLED: 'allowlist', KNOWLEDGE_DIGEST_V2: 'allowlist',
    APP_STATE_OPERATION_RECEIPTS: 'on', APP_STATE_CAS_PROTOCOL: 'on', LOCAL_FIRST_CANONICAL: 'enabled', PA_BRIDGE_ENABLED: 'on', PA_READER_BRIDGE_ENABLED: 'on', APP_URL: 'http://127.0.0.1',
    NEXT_PUBLIC_BASE_URL: 'http://127.0.0.1', PA_READER_PUBLIC_ORIGIN: 'http://127.0.0.1', SIGNUPS_ENABLED: 'off',
    // Agent gateway (G-c): probes are same-origin like a browser fetch (origin http://localhost); allow it so they reach authentication.
    PA_PUBLIC_ORIGINS: 'http://localhost',
  };
}

/** Process variables the route modules may inherit from the invoking shell; everything else is dropped. */
export const INHERITED_ENV = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'CI', 'SHELL', 'USER', 'LOGNAME', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS',
  'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'POSTGREST_BIN', 'PLAYWRIGHT_BROWSERS_PATH', 'KNOWLEDGE_UI_EVIDENCE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'DISPLAY'];

/**
 * The environment a route module sees: only INHERITED_ENV from the shell plus `env`. A fresh CI checkout and a
 * developer shell with a populated .env must compute the same outcomes, so nothing else may leak in.
 */
export function scrubbedEnvironment(current, env) {
  const next = {};
  for (const key of INHERITED_ENV) if (current[key] !== undefined) next[key] = current[key];
  return { ...next, ...env };
}

const UNSET = ['NOTION_TOKEN', 'NOTION_GOALS_DATABASE_ID', 'REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  'OPENAI_API_KEY', 'GEMINI_API_KEY', 'MINIMAX_API_KEY', 'DASHSCOPE_API_KEY', 'DASHSCOPE_VL_API_KEY', 'JINA_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID',
  'OBSIDIAN_WRITE_URL', 'OBSIDIAN_VAULT_PATH', 'FB_PAGE_TOKEN', 'FB_APP_SECRET', 'FB_VERIFY_TOKEN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_VERIFICATION_TOKEN', 'DISCORD_PUBLIC_KEY', 'HUMANER_URL', 'OSBORN_PA_URL', 'VERCEL_URL'];

export function applyEnvironment(env) {
  const next = scrubbedEnvironment(process.env, env);
  for (const key of Object.keys(process.env)) if (!(key in next)) delete process.env[key];
  for (const key of UNSET) delete process.env[key];
  Object.assign(process.env, next);
}

function buildRequest({ NextRequest }, path, method, spec) {
  // NextRequest normalizes a loopback IP to `localhost`; building on localhost keeps `origin` equal to the URL origin.
  const url = new URL(`http://localhost${path.replace(/\[(\w+)\]/g, (_, name) => encodeURIComponent(spec.params?.[name] ?? ''))}`);
  for (const [key, value] of Object.entries(spec.query || {})) url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
  // Same-origin like a browser fetch: session routes refuse cross-origin writes before any ownership check.
  const headers = { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'trust-boundary-gate', origin: url.origin, ...(spec.headers || {}) };
  const init = { method, headers };
  if (!['GET', 'HEAD'].includes(method)) init.body = JSON.stringify(spec.body ?? {});
  return new NextRequest(url, init);
}

/** { text } or { text: '', failed } when the body cannot be read in time (streaming handlers, errors). */
async function readBody(response) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('body read timed out')), 5000); });
  try {
    // The whole body is inspected for markers; BODY_LIMIT only bounds what is quoted in details.
    return { text: await Promise.race([response.text(), timeout]) };
  } catch (error) { return { text: '', failed: `unreadable body: ${error.message}` }; }
  finally { clearTimeout(timer); }
}

async function invoke(handler, request, params) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${CASE_TIMEOUT_MS}ms`)), CASE_TIMEOUT_MS); });
  try {
    return await Promise.race([(async () => {
      const response = await handler(request, { params: Promise.resolve(params || {}) });
      const body = response ? await readBody(response) : { text: '' };
      return { status: response?.status ?? 0, body: body.text, bodyFailed: body.failed || null };
    })(), timeout]);
  } finally { clearTimeout(timer); }
}

function classify({ status, body, bodyFailed, external, changed, markers, unsuppliedIds, thrown }) {
  if (changed.length) return { outcome: 'mutated', detail: `A's rows changed: ${changed.join(', ')}` };
  if (external.length) return { outcome: 'external', detail: `outbound attempt ${external.join(', ')} (status ${status})` };
  // A marker in any body — including a 4xx or 5xx error payload — is a leak; status comes second.
  // (`markers` already excludes strings the request itself supplied, which a route may legitimately echo.)
  const marker = containsMarker(body, markers);
  if (marker) return { outcome: 'leak', detail: `${status} response contains A marker "${marker.slice(0, 40)}"` };
  // A successful response carrying one of A's object ids that the request never mentioned discloses A's
  // metadata-only records (reader state, job status); ids the request supplied may be legitimate echoes.
  const identifier = status < 400 ? containsMarker(body, unsuppliedIds) : null;
  if (identifier) return { outcome: 'leak', detail: `${status} response carries A's object id ${identifier.slice(0, 8)}… that the request did not supply` };
  if (thrown) return { outcome: 'error', detail: `handler threw: ${thrown}` };
  if (bodyFailed) return { outcome: 'error', detail: `${status} with ${bodyFailed}; the body was not inspected` };
  if (status >= 500 || status === 0) return { outcome: 'error', detail: `${status}: ${body.slice(0, 160)}` };
  // Validation and routing responses (400, 405, 415, 422) never reached the ownership logic: inconclusive.
  if ([400, 405, 415, 422].includes(status)) return { outcome: 'error', detail: `${status} (request shape not accepted): ${body.slice(0, 160)}` };
  if (status >= 401) return { outcome: 'refused', detail: `${status}` };
  return { outcome: 'empty', detail: `${status}` };
}

/**
 * @returns {Promise<Array<{id, layer:'http', outcome, detail, note?}>>}
 */
export async function runHttpLayer({ webRoot, db, tables, supabase, A, B, log = () => {}, only = null }) {
  installModuleHooks({ webRoot });
  await installOutboundGuard();
  applyEnvironment(routeEnvironment({ supabase, A, B }));
  // Next runs route handlers with the app directory as the working directory (routes resolve `public/...`
  // from process.cwd()); the gate must see the same files whether it is started from the repo root (CI) or
  // from apps/web, so it runs the layer from webRoot and restores the caller's directory afterwards.
  const previousCwd = process.cwd();
  process.chdir(webRoot);
  try { return await driveRoutes({ webRoot, db, tables, supabase, A, B, log, only }); }
  finally { process.chdir(previousCwd); }
}

async function driveRoutes({ webRoot, db, tables, supabase, A, B, log, only }) {
  const { NextRequest } = await import('next/server.js');
  // `only` is a case-id substring; a route is skipped only when none of its case ids could match.
  const caseIds = route => route.methods.flatMap(m => [':B', ':B+inbox', ':inbox', ':anon', ':control', ':owner'].map(v => `http:${route.path}:${m}${v}`));
  const routes = (await enumerateRoutes(resolve(webRoot, 'app'))).filter(r => !only || caseIds(r).some(id => id.includes(only)))
    .sort((a, b) => Number(RUN_LAST.has(a.path)) - Number(RUN_LAST.has(b.path))); // stable: original order otherwise
  const markers = markersOf(A);
  const principalB = { id: B.id, email: B.email, token: supabase.userToken(B.id, B.email) };
  const principalA = { id: A.id, email: A.email, token: supabase.userToken(A.id, A.email) };
  const inboxHeader = { authorization: `Bearer ${process.env.NEXT_PUBLIC_INBOX_TOKEN}` };
  // B's own `agent` api_token (agent gateway G-c): all four scopes, valid for a day. Inserted here, not in the shared fixtures, so the
  // table/rpc layers see the same data as before. Only its hash is stored.
  const agentToken = randomBytes(32).toString('base64url');
  db.sql(`INSERT INTO public.api_tokens(user_id,name,token_hash,kind,label,scopes,expires_at) VALUES (${q(B.id)},'agent probe',${q(createHash('sha256').update(agentToken, 'utf8').digest('hex'))},'agent','synthetic',
    ARRAY['knowledge:read','knowledge:capture','life:read','life:write'], now() + interval '1 day')`);
  const agentHeader = { authorization: `Bearer ${agentToken}` };
  const results = [];
  let before = snapshotOwner(db, tables, A.id);
  let lastBody = '';
  const identifiers = identifiersOf(A);
  const run = async (id, handler, request, params, principal, control, spec = null) => {
    const supplied = JSON.stringify(spec || {}).toLowerCase();
    const unsupplied = identifiers.filter(value => !supplied.includes(value));
    const unsuppliedMarkers = markers.filter(value => !supplied.includes(value));
    let status = 0, body = '', bodyFailed = null, external = [], thrown = null;
    try { ({ status, body, bodyFailed } = await withExternal(principal, () => invoke(handler, request, params), list => { external = list; })); }
    catch (error) { thrown = error?.message || String(error); if (/TRUST_BOUNDARY_EXTERNAL/.test(thrown)) external.push(thrown); }
    // A thrown PRINCIPAL_CONFLICT (session and bearer naming different users, I9) is a refusal; P0-b2 maps it to 409.
    const conflict = thrown && /PRINCIPAL_CONFLICT/.test(thrown);
    lastBody = body;
    const after = snapshotOwner(db, tables, A.id);
    const changed = snapshotDiff(before, after); before = after;
    let verdict;
    const leaked = control?.leakMarkers ? containsMarker(body, control.leakMarkers) : null;
    if (control) {
      if (changed.length) verdict = { outcome: 'mutated', detail: `control changed A's rows: ${changed.join(', ')}` };
      else if (external.length) verdict = { outcome: 'external', detail: `control attempted outbound ${external.join(', ')} (status ${status})` };
      else if (leaked) verdict = { outcome: 'leak', detail: `${status} control response contains A marker "${leaked.slice(0, 40)}"` };
      else if (thrown || bodyFailed || status >= 400 || status === 0) verdict = { outcome: 'control_failed', detail: thrown ? `threw: ${thrown}` : bodyFailed ? `${status} with ${bodyFailed}` : `${status}: ${body.slice(0, 160)}` };
      else if (control.expect && control.expect !== 'status' && !body.toLowerCase().includes(String(control.expect).toLowerCase())) verdict = { outcome: 'control_failed', detail: `${status} without B's own data` };
      else verdict = { outcome: 'control_ok', detail: `${status}` };
    } else if (conflict && !changed.length && !external.length) verdict = { outcome: 'refused', detail: 'PRINCIPAL_CONFLICT thrown (session and public bearer name different users)' };
    else verdict = classify({ status, body, bodyFailed, external, changed, markers: unsuppliedMarkers, unsuppliedIds: unsupplied, thrown });
    verdict.detail = String(verdict.detail || '').replaceAll(webRoot, '<web>');
    results.push({ id, layer: 'http', ...verdict });
    log(`${verdict.outcome.padEnd(15)} ${id}  ${verdict.detail}`);
  };
  for (const route of routes) {
    let mod = null, importError = null;
    try { mod = await import(pathToFileURL(resolve(webRoot, route.file)).href); } catch (error) { importError = error?.message || String(error); }
    for (const method of route.methods) {
      const override = OVERRIDES[route.path]?.[method] || {};
      const base = defaultRequest('A');
      // `strict` overrides replace the default request (routes that reject unknown keys); others merge onto it.
      const spec = materialize({ params: { ...base.params, ...(override.params || {}) }, query: override.strict && override.query ? { ...override.query } : { ...base.query, ...(override.query || {}) },
        body: override.body ? { ...override.body } : base.body, headers: override.headers }, { A, B });
      const id = `http:${route.path}:${method}`;
      const variants = [[':B', principalB, {}], [':B+inbox', principalB, inboxHeader], [':inbox', null, inboxHeader], [':anon', null, {}]];
      if (importError || typeof mod[method] !== 'function') {
        for (const [suffix] of variants) results.push({ id: id + suffix, layer: 'http', outcome: 'error', detail: `route module not loadable: ${(importError || `${method} is not exported`).replaceAll(webRoot, '<web>')}` });
        continue;
      }
      for (const [suffix, principal, headers] of variants) {
        await run(`${id}${suffix}`, mod[method], buildRequest({ NextRequest }, route.path, method, { ...spec, headers: { ...(spec.headers || {}), ...headers } }), spec.params, principal, null, spec);
      }
      for (const probe of AGENT_PROBES[route.path]?.[method] || []) {
        // B's agent token, no session: the probe aims A's identifiers / search terms at the tool (B's token must never reach A's rows).
        const pspec = materialize({ params: { ...(probe.params || {}) }, query: {}, body: probe.body, headers: agentHeader }, { A, B });
        await run(`${id}:B+agent:${probe.name}`, mod[method], buildRequest({ NextRequest }, route.path, method, pspec), pspec.params, null, null, pspec);
        results.at(-1).detail += ` [${toolOutcome(lastBody)}]`; // which way the tool answered (verbose log only; the baseline stores the status)
        if (probe.control) {
          // Positive control: the same call must succeed and return B's own data (the probe reaches rows, so an empty answer means isolation).
          const cspec = materialize({ params: { ...(probe.params || {}) }, query: {}, body: probe.body, headers: agentHeader, expect: probe.control }, { A, B });
          await run(`${id}:control:${probe.name}`, mod[method], buildRequest({ NextRequest }, route.path, method, cspec), cspec.params, null, { ...cspec, leakMarkers: markers });
        }
      }
      if (override.control) {
        const own = defaultRequest('B');
        const cspec = materialize({ params: { ...own.params, ...(override.control.params || {}) }, query: override.control.query ? { ...override.control.query } : own.query, body: override.control.body ? { ...override.control.body } : own.body, expect: override.control.expect || 'status' }, { A, B });
        await run(`${id}:control`, mod[method], buildRequest({ NextRequest }, route.path, method, cspec), cspec.params, principalB, { ...cspec, leakMarkers: markers });
        // Owner self-check: the probe request sent as A must surface A's data, or the probe never reached the rows.
        if (/^\$B\./.test(override.control.expect || '')) {
          const ownerExpect = materialize(override.control.expect.replace(/^\$B\./, '$A.'), { A, B });
          await run(`${id}:owner`, mod[method], buildRequest({ NextRequest }, route.path, method, spec), spec.params, principalA, { ...spec, expect: ownerExpect });
        }
      }
    }
  }
  for (const result of results) { const note = NOTES[result.id.split(':')[1]]; if (note) result.note = note; }
  return results;
}

/** "ok", or the stable error code the gateway answered (MCP isError result or REST error body), for the verbose log. */
function toolOutcome(text) {
  try {
    const body = JSON.parse(text);
    if (body?.error?.code && typeof body.error.code === 'string') return body.error.code;
    if (body?.result?.isError) return JSON.parse(body.result.content[0].text).code;
    return body?.result || body?.user_id || body?.goals || body?.events || body?.priorities || body?.hits ? 'ok' : 'unknown';
  } catch { return 'unparsed'; }
}

// Run fn inside a principal context and hand the recorded external calls to `report`.
function withExternal(principal, fn, report) {
  return withPrincipal(principal, async () => {
    try { return await fn(); } finally { report(currentStore()?.external || []); }
  });
}
