#!/usr/bin/env node
// OSBORN PA Agent Gateway, packages G-a (credentials + migration) and G-b (gateway core, section 4.7) PostgreSQL gates
// (docs/superpowers/specs/2026-10-23-pa-agent-gateway-mcp-design.md §3.1, §3.5, §4.2, §8, §9 G-a row) for
// supabase/migrations/20261023130000_agent_gateway.sql:
//   node apps/web/scripts/test-agent-gateway-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary harness), plus the real
// PostgREST binary for the JS-service parity checks. No application credentials, no network beyond loopback. All users,
// tokens and articles are synthetic and generated here; no token value is ever printed.
// Covers: agent kind / scope CHECK / expiry / issue / revoke / limit; non-agent kinds unchanged through the new defaults; RLS and
// column grants; has_function_privilege on every new or rebuilt signature; TOKEN_OWNER_MISMATCH; idempotency (concurrent
// same key blocks then replays, mismatch, no pending residue, 7-day window); agent_capture (retry replays the first response,
// 8192-char URL); goal create/update/complete/place and event move (parity with the JS services, STALE_UPDATE, NOT_FOUND,
// timezone validation, DST); rate buckets (fixed windows, fail closed); call log; erase (plan rows, hold fencing).
// G-b (4.7): resolveAgentPrincipal + invokeTool with the real services over PostgREST: every write tool's RPC parameters,
// the write-free goals.list virtual rollover, calendar links, STALE_UPDATE, isolation, knowledge.save replay, quota, audit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT } from './trust-boundary/lib/pg.mjs';
import { startLocalSupabase } from './trust-boundary/lib/supabase-local.mjs';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const MIGRATION = '20261023130000_agent_gateway.sql';
const migration = readFileSync(new URL(`../../../supabase/migrations/${MIGRATION}`, import.meta.url), 'utf8');
const rollback = readFileSync(new URL(`../../../supabase/rollbacks/${MIGRATION}`, import.meta.url), 'utf8');
const meteredSQL = readFileSync(new URL('../../../supabase/migrations/20261214170000_agent_metered_call.sql', import.meta.url), 'utf8');
const undoMetered = readFileSync(new URL('../../../supabase/rollbacks/20261214170000_agent_metered_call.sql', import.meta.url), 'utf8');
const timezoneSQL = readFileSync(new URL('../../../supabase/migrations/20261215033000_gateway_timezone_checks.sql', import.meta.url), 'utf8');
const undoTimezone = readFileSync(new URL('../../../supabase/rollbacks/20261215033000_gateway_timezone_checks.sql', import.meta.url), 'utf8');
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};

const db = await createDatabase(repoRoot);
const service = statement => db.asUserJson(null, 'service_role', statement);
const asUser = (u, statement) => db.asUserJson(u, 'authenticated', statement);
const tag = () => randomUUID().slice(0, 8);
const count = statement => Number(db.sql(statement));

/** Concurrent psql sessions: each gets its own connection; resolves with {ms, out, err, code}. */
function session(sql) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db.name],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
    child.on('close', code => resolve({ ms: Date.now() - started, out: out.trim(), err, code }));
    child.stdin.end(sql);
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const asService = statement => db.as(null, 'service_role', statement);

function addUser(name) {
  const id = randomUUID();
  db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(`${name}-${tag()}@synthetic.test`)});
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(id)},1) ON CONFLICT DO NOTHING`);
  return id;
}
const SCOPES = ['knowledge:read', 'knowledge:capture', 'life:read', 'life:write'];
const arr = values => `ARRAY[${values.map(q).join(',')}]::text[]`;
/** issue_api_token as the signed-in user; returns the response (carries the plaintext: never printed). */
const issue = (user, kind, label, scopes, seconds) => asUser(user, `SELECT public.issue_api_token(${q(kind)}, ${label === null ? 'NULL' : q(label)}, ${arr(scopes)}, ${seconds === null ? 'NULL::integer' : seconds})`);
const issueTwo = (user, kind, label) => asUser(user, `SELECT public.issue_api_token(${q(kind)}, ${label === null ? 'NULL' : q(label)})`);
const resolve = token => service(`SELECT public.resolve_api_token(${q(sha256(token))})`);

try {
  const A = addUser('a'), B = addUser('b');
  const FOUR_ROLES = ['anon', 'authenticated', 'service_role'];

  // ── 1. credentials: kind, scope CHECK, expiry, issue, resolve, revoke ───────────────────────────────────────────────
  // 1.1 the four-parameter signature replaced the two-parameter one; non-agent kinds keep their exact behaviour.
  eq(db.sql(`SELECT to_regprocedure('public.issue_api_token(text,text)') IS NULL`), 't', 'the two-parameter issue_api_token is gone (no ambiguous overload)');
  eq(db.sql(`SELECT to_regprocedure('public.issue_api_token(text,text,text[],integer)') IS NOT NULL`), 't', 'the four-parameter issue_api_token exists');
  const clip = issueTwo(A, 'clipper', '  Mac mini  ');
  eq(Object.keys(clip).sort(), ['created_at', 'id', 'kind', 'label', 'ok', 'token'], 'a non-agent issuance returns exactly the old keys');
  eq([clip.ok, clip.kind, clip.label], [true, 'clipper', 'Mac mini'], 'clipper issued through the two-argument call');
  ok(/^[A-Za-z0-9_-]{43}$/.test(clip.token), 'clipper token shape');
  eq(db.sql(`SELECT scopes::text || '|' || coalesce(expires_at::text, 'null') FROM public.api_tokens WHERE id = ${q(clip.id)}`), '{}|null', 'a non-agent row has no scopes and no expiry');
  eq(db.json(`SELECT payload FROM public.audit_log WHERE user_id = ${q(A)} AND event = 'token.issued' AND payload->>'id' = ${q(clip.id)}`), { id: clip.id, kind: 'clipper', label: 'Mac mini' }, 'non-agent audit payload unchanged');
  eq(resolve(clip.token), { ok: true, id: clip.id, user_id: A, kind: 'clipper', scopes: [], expires_at: null }, 'a clipper token resolves (new keys are empty)');
  fails(() => asUser(A, `SELECT public.issue_api_token('clipper', 'x', ${arr(['life:read'])}, NULL)`), /TOKEN_SCOPES_INVALID/, 'a non-agent kind refuses scopes');
  fails(() => asUser(A, `SELECT public.issue_api_token('ima_connector', 'x', '{}'::text[], 3600)`), /TOKEN_EXPIRY_INVALID/, 'a non-agent kind refuses an expiry');
  fails(() => asUser(A, `SELECT public.issue_api_token('nope', 'x')`), /TOKEN_KIND_INVALID/, 'unknown kind');
  fails(() => asUser(A, `SELECT public.issue_api_token('agent', 'x', '{}'::text[], 3600)`), /TOKEN_SCOPES_INVALID/, 'agent without scopes');
  fails(() => asUser(A, `SELECT public.issue_api_token('agent', 'x', ${arr(['life:read', 'admin'])}, 3600)`), /TOKEN_SCOPES_INVALID/, 'agent with an unknown scope');
  fails(() => asUser(A, `SELECT public.issue_api_token('agent', 'x', ARRAY['life:read', NULL]::text[], 3600)`), /TOKEN_SCOPES_INVALID/, 'agent with a NULL scope');
  fails(() => asUser(A, `SELECT public.issue_api_token('agent', 'x', NULL, 3600)`), /TOKEN_SCOPES_INVALID/, 'agent with NULL scopes');
  for (const bad of ['NULL::integer', '0', '3599', '7776001', '-5']) {
    fails(() => asUser(A, `SELECT public.issue_api_token('agent', 'x', ${arr(['life:read'])}, ${bad})`), /TOKEN_EXPIRY_INVALID/, `agent expiry ${bad} refused`);
  }
  fails(() => db.asUser(null, 'service_role', `SELECT public.issue_api_token('agent', 'x', ${arr(['life:read'])}, 3600)`), /permission denied/, 'service_role cannot issue');
  fails(() => db.asUser(null, 'anon', `SELECT public.issue_api_token('agent', 'x', ${arr(['life:read'])}, 3600)`), /permission denied/, 'anon cannot issue');
  eq(count(`SELECT count(*) FROM public.api_tokens WHERE kind = 'agent'`), 0, 'no refused request left a row');

  // 1.2 issue an agent token: scopes normalised, expiry from the database clock, plaintext once.
  const a1 = issue(A, 'agent', 'Claude Code', ['life:write', 'knowledge:read', 'life:write'], 3600);
  eq(Object.keys(a1).sort(), ['created_at', 'expires_at', 'id', 'kind', 'label', 'ok', 'scopes', 'token'], 'agent issuance returns scopes and expires_at too');
  eq([a1.ok, a1.kind, a1.label, a1.scopes], [true, 'agent', 'Claude Code', ['knowledge:read', 'life:write']], 'scopes are de-duplicated and ordered');
  ok(/^[A-Za-z0-9_-]{43}$/.test(a1.token), 'agent token shape');
  const drift = Math.abs(Date.parse(a1.expires_at) - Date.parse(a1.created_at) - 3600 * 1000);
  ok(drift < 5000, `expires_at = database now() + 3600 s (drift ${drift} ms)`);
  eq(db.sql(`SELECT (expires_at - created_at) BETWEEN interval '3599 seconds' AND interval '3601 seconds' FROM public.api_tokens WHERE id = ${q(a1.id)}`), 't', 'stored expiry matches');
  eq(db.json(`SELECT payload FROM public.audit_log WHERE user_id = ${q(A)} AND event = 'token.issued' AND payload->>'id' = ${q(a1.id)}`),
    { id: a1.id, kind: 'agent', label: 'Claude Code', scopes: ['knowledge:read', 'life:write'], expires_at: a1.expires_at }, 'agent audit payload carries scopes and expiry');
  eq(db.sql(`SELECT count(*) FROM public.api_tokens WHERE token_hash = ${q(a1.token)}`), '0', 'the plaintext is not stored');
  eq(db.sql(`SELECT token_hash FROM public.api_tokens WHERE id = ${q(a1.id)}`), sha256(a1.token), 'only the sha256 is stored');

  // 1.3 resolve: scopes and expiry travel with the token; expiry and revocation are indistinguishable NOT_FOUND.
  const r1 = resolve(a1.token);
  eq([r1.ok, r1.id, r1.user_id, r1.kind, r1.scopes], [true, a1.id, A, 'agent', ['knowledge:read', 'life:write']], 'agent token resolves with its scopes');
  eq(Date.parse(r1.expires_at), Date.parse(a1.expires_at), 'resolve returns expires_at');
  db.sql(`UPDATE public.api_tokens SET expires_at = now() - interval '1 second' WHERE id = ${q(a1.id)}`);
  eq(resolve(a1.token), { ok: false, code: 'NOT_FOUND' }, 'an expired agent token no longer resolves');
  db.sql(`UPDATE public.api_tokens SET expires_at = now() + interval '1 hour' WHERE id = ${q(a1.id)}`);
  eq(resolve(a1.token).ok, true, 'and resolves again when the expiry is in the future');
  const revoked = asUser(A, `SELECT public.revoke_api_token(${q(a1.id)})`);
  eq(revoked.ok, true, 'revoked');
  eq(resolve(a1.token), { ok: false, code: 'NOT_FOUND' }, 'a revoked agent token no longer resolves (same answer as expiry)');
  eq(asUser(B, `SELECT public.revoke_api_token(${q(a1.id)})`), { ok: false, code: 'NOT_FOUND' }, 'another user cannot revoke it');

  // 1.4 per-kind limit counts only live (unrevoked, unexpired) tokens.
  const many = [];
  for (let i = 0; i < 10; i += 1) many.push(issue(B, 'agent', `t${i}`, ['life:read'], 3600));
  eq(many.every(t => t.ok), true, 'ten live agent tokens');
  eq(issue(B, 'agent', 'eleventh', ['life:read'], 3600), { ok: false, code: 'TOKEN_LIMIT' }, 'the eleventh is refused');
  db.sql(`UPDATE public.api_tokens SET expires_at = now() - interval '1 minute' WHERE id = ${q(many[0].id)}`);
  eq(issue(B, 'agent', 'after-expiry', ['life:read'], 3600).ok, true, 'an expired token frees its slot');
  eq(issueTwo(B, 'clipper', 'c').ok, true, 'the limit is per kind');

  // 1.5 table constraints (direct writes by the owner role, as a migration or a bug would do them).
  const insertToken = (kind, scopes, expires) => `INSERT INTO public.api_tokens(user_id,name,token_hash,kind,scopes,expires_at) VALUES (${q(A)}, 'x', ${q(sha256(randomBytes(8).toString('hex')))}, ${kind === null ? 'NULL' : q(kind)}, ${scopes}, ${expires})`;
  fails(() => db.sql(insertToken('agent', `'{}'::text[]`, `now() + interval '1 hour'`)), /api_tokens_agent_scopes_check/, 'CHECK: an agent row needs a scope');
  fails(() => db.sql(insertToken('agent', arr(['life:read', 'root']), `now() + interval '1 hour'`)), /api_tokens_agent_scopes_check/, 'CHECK: an agent row only takes allowed scopes');
  fails(() => db.sql(insertToken('agent', arr(['life:read']), 'NULL')), /api_tokens_agent_expiry_check/, 'CHECK: an agent row needs an expiry');
  db.sql(insertToken('agent', arr(SCOPES), `now() + interval '1 day'`));
  db.sql(insertToken('clipper', `'{clip,read}'::text[]`, 'NULL'));
  db.sql(insertToken(null, `'{whatever}'::text[]`, 'NULL'));
  eq(count(`SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_kind_check' AND pg_get_constraintdef(oid) LIKE '%agent%'`), 1, 'the kind check admits agent');
  fails(() => db.sql(insertToken('nope', `'{}'::text[]`, 'NULL')), /api_tokens_kind_check/, 'and still refuses unknown kinds');
  eq(count(`SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_api_tokens_user_id'`), 1, 'composite-FK target index exists');

  // 1.6 RLS and column grants: clients read their own rows, expires_at included, never the hash.
  eq(asUser(A, `SELECT jsonb_build_object('n', count(*), 'agent', count(*) FILTER (WHERE kind = 'agent'), 'withExpiry', count(expires_at)) FROM public.api_tokens`).agent >= 1, true, 'A sees its agent rows');
  eq(asUser(B, `SELECT count(*) FROM public.api_tokens WHERE user_id = ${q(A)}`), 0, 'B sees none of A\'s token rows');
  eq(asUser(A, `SELECT count(expires_at) FROM public.api_tokens WHERE kind = 'agent'`) >= 1, true, 'expires_at is readable by the owner (column grant)');
  fails(() => asUser(A, `SELECT token_hash FROM public.api_tokens`), /permission denied/, 'the hash stays hidden');
  fails(() => asUser(A, `SELECT * FROM public.api_tokens`), /permission denied/, 'SELECT * stays refused');
  fails(() => asUser(A, `UPDATE public.api_tokens SET expires_at = now() + interval '90 days' WHERE user_id = ${q(A)}`), /permission denied/, 'clients cannot extend an expiry');

  // ── 2. tables, privileges, RLS, deletion plan, ownership check ───────────────────────────────────────────────────────
  const TABLES = ['agent_call_log', 'agent_idempotency', 'agent_rate_bucket'];
  // Fresh agent tokens for the rest of the run.
  const tokenOf = (user, label = 'harness', scopes = SCOPES) => issue(user, 'agent', label, scopes, 86400);
  const tA = tokenOf(A, 'A-main'), tB = tokenOf(addUser('b2'), 'B-main');
  const userOfB = db.sql(`SELECT user_id FROM public.api_tokens WHERE id = ${q(tB.id)}`);
  for (const t of TABLES) {
    const rel = `public.${t}`;
    eq(db.sql(`SELECT relrowsecurity FROM pg_class WHERE oid = ${q(rel)}::regclass`), 't', `${t}: RLS enabled`);
    for (const role of FOUR_ROLES) {
      eq(db.sql(`SELECT has_table_privilege('${role}', ${q(rel)}, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`), 'f', `${t}: ${role} has no write privilege`);
    }
    eq(db.sql(`SELECT has_table_privilege('service_role', ${q(rel)}, 'SELECT')`), 'f', `${t}: service_role reads it only through the RPCs`);
    eq(db.sql(`SELECT has_table_privilege('anon', ${q(rel)}, 'SELECT')`), 'f', `${t}: anon cannot read`);
    eq(db.sql(`SELECT has_any_column_privilege('anon', ${q(rel)}, 'SELECT')`), 'f', `${t}: anon has no column privilege`);
    eq(count(`SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = ${q(t)} AND cmd = 'SELECT' AND roles = '{authenticated}'`), 1, `${t}: one own-rows SELECT policy for authenticated`);
    eq(count(`SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = ${q(t)} AND cmd <> 'SELECT'`), 0, `${t}: no write policy`);
    eq(count(`SELECT count(*) FROM pg_constraint WHERE conrelid = ${q(rel)}::regclass AND contype = 'f' AND confrelid = 'public.api_tokens'::regclass AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (user_id, token_id) REFERENCES api_tokens(user_id, id) ON DELETE CASCADE%'`), 1,
      `${t}: composite FK (user_id, token_id) -> api_tokens(user_id, id)`);
    eq(count(`SELECT count(*) FROM pg_constraint WHERE conrelid = ${q(rel)}::regclass AND contype = 'f' AND confrelid = 'auth.users'::regclass`), 1, `${t}: user_id references auth.users`);
  }
  eq(count(`SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.agent_idempotency'::regclass AND contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (token_id, tool, idem_key)'`), 1, 'idempotency is unique per (token, tool, key)');
  eq(count(`SELECT count(*) FROM pg_indexes WHERE tablename = 'agent_rate_bucket' AND indexdef LIKE '%UNIQUE%(user_id, tool_class, window_start)%'`), 1, 'rate buckets are unique per user, class and window (not per token)');
  // Deletion plan: the three tables go before api_tokens (ord 20).
  eq(db.json(`SELECT coalesce(jsonb_agg(jsonb_build_array(ord, relation::text, predicate) ORDER BY ord), '[]') FROM account_erase_private.plan WHERE relation::text LIKE 'agent\\_%' OR relation::text LIKE 'public.agent\\_%'`),
    [[12, 'agent_call_log', 'user_id = $1'], [14, 'agent_idempotency', 'user_id = $1'], [16, 'agent_rate_bucket', 'user_id = $1']], 'erase plan rows 12 / 14 / 16');
  eq(db.sql(`SELECT ord FROM account_erase_private.plan WHERE relation = 'public.api_tokens'::regclass`), '20', 'api_tokens stays at ord 20');
  // RLS: own rows only (rows are written through the RPCs below; read isolation is re-checked after they exist).

  // Function grants: every new or rebuilt signature, all four grantee sets (PUBLIC via the ACL itself).
  const SERVICE_FNS = [
    'agent_call_observe(uuid,uuid,text,boolean,text,integer)', 'agent_rate_take(uuid,uuid,text,timestamptz,integer)',
    'agent_capture(uuid,uuid,text,text,jsonb,jsonb)',
    'agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text)',
    'agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb)', 'agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz)',
    'agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean)', 'agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb)',
    'agent_gateway_prune()', 'resolve_api_token(text)'];
  const grantsOf = signature => {
    const row = db.json(`SELECT jsonb_build_object('public', EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'),
        'anon', has_function_privilege('anon', p.oid, 'EXECUTE'), 'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
        'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'))
      FROM pg_proc p WHERE p.oid = ${q(`public.${signature}`)}::regprocedure`);
    return row;
  };
  for (const fn of SERVICE_FNS) eq(grantsOf(fn), { public: false, anon: false, authenticated: false, service_role: true }, `${fn}: EXECUTE for service_role only`);
  eq(grantsOf('issue_api_token(text,text,text[],integer)'), { public: false, anon: false, authenticated: true, service_role: false }, 'issue_api_token: authenticated only');
  eq(grantsOf('revoke_api_token(uuid)'), { public: false, anon: false, authenticated: true, service_role: false }, 'revoke_api_token unchanged');
  // The p_user functions sit behind the deletion-hold wrapper; the inner implementation is not callable by any API role.
  for (const fn of SERVICE_FNS.filter(f => f.startsWith('agent_') && f !== 'agent_gateway_prune()')) {
    eq(db.sql(`SELECT account_erase_private.wrapped_pair_ok(${q(`public.${fn}`)}::regprocedure)`), 't', `${fn}: hold-wrapped pair validates`);
    const inner = `account_erase_inner.${fn}`;
    eq(db.sql(`SELECT has_function_privilege('anon', ${q(inner)}, 'EXECUTE') OR has_function_privilege('authenticated', ${q(inner)}, 'EXECUTE') OR has_function_privilege('service_role', ${q(inner)}, 'EXECUTE')`), 'f', `${fn}: inner implementation has no API grant`);
  }
  eq(db.sql(`SELECT has_schema_privilege('anon', 'agent_gateway_private', 'USAGE') OR has_schema_privilege('authenticated', 'agent_gateway_private', 'USAGE') OR has_schema_privilege('service_role', 'agent_gateway_private', 'USAGE')`), 'f', 'helper schema is closed to API roles');

  // Token ownership: service_role passes A's token with B's user (and the reverse, and a non-agent token): refused, nothing written.
  const observe = (user, token, tool = 'pa.goals.list', okFlag = true, code = 'null', ms = 12) =>
    service(`SELECT public.agent_call_observe(${q(user)}, ${token ? q(token) : 'NULL::uuid'}, ${q(tool)}, ${okFlag}, ${code === 'null' ? 'NULL' : q(code)}, ${ms})`);
  const callRows = () => count(`SELECT count(*) FROM public.agent_call_log`);
  const clipOfA = clip.id;
  for (const [user, token, why] of [[userOfB, tA.id, 'A\'s token with B\'s user'], [A, tB.id, 'B\'s token with A\'s user'], [A, clipOfA, 'a clipper token of the right user'], [A, randomUUID(), 'an unknown token'], [A, null, 'a NULL token']]) {
    fails(() => observe(user, token), /TOKEN_OWNER_MISMATCH/, `observe: ${why}`);
    fails(() => service(`SELECT public.agent_rate_take(${q(user)}, ${token ? q(token) : 'NULL::uuid'}, 'read', date_trunc('minute', now()), 100)`), /TOKEN_OWNER_MISMATCH/, `rate_take: ${why}`);
  }
  eq(callRows(), 0, 'no mismatch wrote a call-log row');
  eq(count(`SELECT count(*) FROM public.agent_rate_bucket`), 0, 'no mismatch wrote a bucket');
  fails(() => db.sql(`\\set VERBOSITY verbose\n${asService(`SELECT public.agent_call_observe(${q(userOfB)}, ${q(tA.id)}, 'pa.x', true, NULL, 1)`)}`), /42501/, 'mismatch is SQLSTATE 42501');

  // agent_call_observe: a content-free audit row (tool name, outcome, code, duration), also after revocation or expiry.
  eq(observe(A, tA.id, 'pa.goals.list', true, 'null', 12), { ok: true }, 'observe answers ok');
  eq(observe(A, tA.id, 'pa.goals.create', false, 'SCOPE_REQUIRED', 3), { ok: true }, 'a failed call is logged with its code');
  eq(db.json(`SELECT coalesce(jsonb_agg(jsonb_build_object('tool', tool, 'ok', ok, 'code', code, 'ms', duration_ms) ORDER BY id), '[]') FROM public.agent_call_log WHERE token_id = ${q(tA.id)}`),
    [{ tool: 'pa.goals.list', ok: true, code: null, ms: 12 }, { tool: 'pa.goals.create', ok: false, code: 'SCOPE_REQUIRED', ms: 3 }], 'rows hold exactly tool, outcome, code, duration');
  eq(db.sql(`SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_call_log'`),
    'id,user_id,token_id,tool,ok,code,duration_ms,created_at', 'the audit table has no parameter, result, IP or user-agent column');
  fails(() => observe(A, tA.id, '', true), /INVALID_INPUT/, 'empty tool refused');
  fails(() => observe(A, tA.id, 'x'.repeat(65), true), /INVALID_INPUT/, 'oversized tool refused');
  fails(() => observe(A, tA.id, 'pa.x', true, 'y'.repeat(65)), /INVALID_INPUT/, 'oversized code refused');
  fails(() => observe(A, tA.id, 'pa.x', true, 'null', -1), /INVALID_INPUT/, 'negative duration refused');
  fails(() => service(`SELECT public.agent_call_observe(${q(A)}, ${q(tA.id)}, 'pa.x', NULL, NULL, 1)`), /INVALID_INPUT/, 'NULL outcome refused');
  const tExpired = tokenOf(A, 'to-expire');
  db.sql(`UPDATE public.api_tokens SET expires_at = now() - interval '1 minute' WHERE id = ${q(tExpired.id)}`);
  eq(observe(A, tExpired.id, 'pa.late', true).ok, true, 'a late audit write for an expired token is still recorded');
  asUser(A, `SELECT public.revoke_api_token(${q(tExpired.id)})`);
  eq(observe(A, tExpired.id, 'pa.late2', true).ok, true, 'and for a revoked one');

  // RLS on the new tables: each user sees only their own rows; clients cannot write.
  observe(userOfB, tB.id, 'pa.whoami', true);
  eq(asUser(A, `SELECT count(*) FROM public.agent_call_log`), callRows() - 1, 'A reads its own rows only');
  eq(asUser(userOfB, `SELECT count(*) FROM public.agent_call_log`), 1, 'B reads its own row only');
  eq(asUser(userOfB, `SELECT count(*) FROM public.agent_call_log WHERE user_id = ${q(A)}`), 0, 'B cannot see A\'s rows even by filter');
  fails(() => db.asUser(null, 'anon', `SELECT count(*) FROM public.agent_call_log`), /permission denied/, 'anon cannot read');
  fails(() => db.asUser(null, 'service_role', `SELECT count(*) FROM public.agent_call_log`), /permission denied/, 'service_role has no direct table access');
  fails(() => asUser(A, `INSERT INTO public.agent_call_log(user_id,token_id,tool,ok,duration_ms) VALUES (${q(A)}, ${q(tA.id)}, 'forged', true, 1)`), /permission denied/, 'clients cannot insert');
  fails(() => asUser(A, `DELETE FROM public.agent_call_log`), /permission denied/, 'clients cannot delete');
  fails(() => asUser(A, `UPDATE public.agent_call_log SET ok = false`), /permission denied/, 'clients cannot update');

  // agent_rate_take: fixed windows, per user, fail closed.
  const minute = () => db.sql(`SELECT to_char(date_trunc('minute', now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  const day = () => db.sql(`SELECT to_char(date_trunc('day', now() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  const take = (user, token, cls, window, limit) => service(`SELECT public.agent_rate_take(${q(user)}, ${q(token)}, ${q(cls)}, ${q(window)}::timestamptz, ${limit})`);
  const w0 = minute();
  const tA2 = tokenOf(A, 'A-second');
  const t1 = take(A, tA.id, 'write', w0, 3), t2 = take(A, tA2.id, 'write', w0, 3), t3 = take(A, tA.id, 'write', w0, 3);
  eq([t1.ok, t1.count, t2.ok, t2.count, t3.ok, t3.count], [true, 1, true, 2, true, 3], 'a second token of the same user shares the bucket (a new token does not reset the quota)');
  const t4 = take(A, tA2.id, 'write', w0, 3);
  eq([t4.ok, t4.code, t4.count], [false, 'RATE_LIMITED', 4], 'the fourth call in the window is refused');
  ok(Number.isInteger(t4.retry_after_s) && t4.retry_after_s >= 1 && t4.retry_after_s <= 61, `retry_after_s within the window (${t4.retry_after_s})`);
  eq(count(`SELECT count FROM public.agent_rate_bucket WHERE user_id = ${q(A)} AND tool_class = 'write' AND window_start = ${q(w0)}::timestamptz`), 4, 'the refused attempt is counted');
  eq(count(`SELECT count(*) FROM public.agent_rate_bucket WHERE user_id = ${q(A)} AND tool_class = 'write'`), 1, 'one bucket row per user, class and window');
  eq(take(A, tA.id, 'read', w0, 3).count, 1, 'classes are separate buckets');
  eq(take(userOfB, tB.id, 'write', w0, 3).count, 1, 'users are separate buckets');
  const next = db.sql(`SELECT to_char((${q(w0)}::timestamptz + interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  eq(take(A, tA.id, 'write', next, 3).count, 1, 'the next fixed window starts from zero');
  const d0 = day();
  eq(take(A, tA.id, 'search_day', d0, 2000).ok, true, 'a day-class window is a UTC day');
  eq(take(A, tA.id, 'search_day', d0, 1).ok, false, 'a limit of one refuses the second search in the day');
  const dayRetry = take(A, tA.id, 'search_day', d0, 1).retry_after_s;
  ok(dayRetry >= 1 && dayRetry <= 86401, `day retry_after_s ${dayRetry}`);
  for (const [cls, window, limit, why] of [
    ['burst', w0, 3, 'unknown class'], ['write', `2001-01-01T00:00:30Z`, 3, 'misaligned window'], ['write', `2001-01-01T00:00:00Z`, 3, 'a window in the distant past'],
    ['search_day', `${d0.slice(0, 11)}01:00:00Z`, 3, 'a day window that is not midnight UTC'], ['write', w0, 0, 'limit 0'], ['write', w0, 1000001, 'limit above the cap']]) {
    fails(() => take(A, tA.id, cls, window, limit), /INVALID_INPUT/, `rate_take refuses ${why} (fail closed: an error, never ok:true)`);
  }
  fails(() => service(`SELECT public.agent_rate_take(${q(A)}, ${q(tA.id)}, 'write', NULL, 3)`), /INVALID_INPUT/, 'NULL window refused');
  eq(count(`SELECT count FROM public.agent_rate_bucket WHERE user_id = ${q(A)} AND tool_class = 'write' AND window_start = ${q(w0)}::timestamptz`), 4, 'refusals wrote nothing');
  // bucket and log retention
  db.sql(`INSERT INTO public.agent_rate_bucket(user_id, token_id, tool_class, window_start, count) VALUES (${q(A)}, ${q(tA.id)}, 'read', now() - interval '3 days', 5)`);
  db.sql(`INSERT INTO public.agent_call_log(user_id, token_id, tool, ok, duration_ms, created_at) VALUES (${q(A)}, ${q(tA.id)}, 'old', true, 1, now() - interval '31 days')`);
  const pruned = service(`SELECT public.agent_gateway_prune()`);
  eq([pruned.ok, pruned.call_log, pruned.rate_bucket, pruned.idempotency >= 0], [true, 1, 1, true], 'prune removes call-log rows past 30 days and buckets past 2 days');
  eq(count(`SELECT count(*) FROM public.agent_call_log WHERE tool = 'old'`), 0, 'old log row gone');
  eq(count(`SELECT count(*) FROM public.agent_call_log WHERE tool = 'pa.goals.list'`), 1, 'recent rows stay');

  // ── 3. idempotent write RPCs: skeleton, goals, completion, placement, move ───────────────────────────────────────────
  const U = addUser('u'), V = addUser('v');
  const tU = tokenOf(U, 'U-1'), tU2 = tokenOf(U, 'U-2'), tV = tokenOf(V, 'V-1');
  const lit = v => (v === undefined || v === null ? 'NULL' : q(v));
  const hashOf = (...parts) => sha256(JSON.stringify(parts));
  const goalCreateSql = (u, t, key, hash, i = {}) => `SELECT public.agent_goal_create(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${lit(i.text)}, ${lit(i.horizon)}, ${lit(i.target_date)}, ${lit(i.due_at)}, ${lit(i.note)}, ${lit(i.parent)}, ${i.priority == null ? 'NULL' : i.priority}, ${lit(i.timezone)})`;
  const goalCreate = (u, t, key, i = {}, hash = hashOf('goals.create', i)) => service(goalCreateSql(u, t, key, hash, i));
  const goalUpdate = (u, t, key, goal, since, patch, hash = hashOf('goals.update', goal, since, patch)) =>
    service(`SELECT public.agent_goal_update(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${q(goal)}::uuid, ${since ? `${q(since)}::timestamptz` : 'NULL::timestamptz'}, ${qj(patch)})`);
  const goalComplete = (u, t, key, goal, done, since, hash = hashOf('goals.complete', goal, done, since)) =>
    service(`SELECT public.agent_goal_complete(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${q(goal)}::uuid, ${done}, ${since ? `${q(since)}::timestamptz` : 'NULL::timestamptz'})`);
  const place = (u, t, key, goal, i = {}, hash = hashOf('schedule.place', goal, i)) =>
    service(`SELECT public.agent_goal_place(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${q(goal)}::uuid, ${lit(i.date)}, ${lit(i.time_start)}, ${lit(i.time_end)}, ${lit(i.timezone)}, ${i.sync === undefined ? 'NULL' : i.sync})`);
  const move = (u, t, key, event, since, patch, hash = hashOf('schedule.move', event, since, patch)) =>
    service(`SELECT public.agent_event_move(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${q(event)}::uuid, ${since ? `${q(since)}::timestamptz` : 'NULL::timestamptz'}, ${qj(patch)})`);
  const goalRow = id => db.json(`SET timezone = 'UTC'; SELECT to_jsonb(g) FROM public.goals g WHERE id = ${q(id)}`);
  const eventRow = id => db.json(`SET timezone = 'UTC'; SELECT to_jsonb(e) FROM public.calendar_events e WHERE id = ${q(id)}`);
  const idemRows = (token, key) => count(`SELECT count(*) FROM public.agent_idempotency WHERE token_id = ${q(token)} AND idem_key = ${q(key)}`);
  const goalCount = (user, text) => count(`SELECT count(*) FROM public.goals WHERE user_id = ${q(user)} AND title = ${q(text)}`);
  const firstLine = out => JSON.parse(out.split('\n')[0]);

  // 3.1 skeleton: first call writes, retry replays the first response, a different request body on the same key is a mismatch.
  const c1 = goalCreate(U, tU.id, 'k-1', { text: 'Ship the gateway', horizon: 'this_week', note: 'first' });
  eq([c1.ok, c1.goal.text, c1.goal.column, c1.goal.status, c1.goal.done, c1.goal.rolloverPolicy, c1.goal.note], [true, 'Ship the gateway', 'this_week', 'todo', false, 'automatic', 'first'], 'goal created');
  eq(goalRow(c1.goal.id).source_channel, 'agent', 'the row carries the agent channel');
  const idem1 = db.json(`SELECT to_jsonb(i) FROM public.agent_idempotency i WHERE token_id = ${q(tU.id)} AND idem_key = 'k-1'`);
  eq([idem1.user_id, idem1.tool, idem1.http_status, idem1.client_event_uuid], [U, 'pa.goals.create', 200, null], 'the idempotency row is bound to the user, tool and token and carries the status');
  eq(idem1.response, c1, 'the stored response is the full first response');
  eq(goalCreate(U, tU.id, 'k-1', { text: 'Ship the gateway', horizon: 'this_week', note: 'first' }), c1, 'a retry replays the first response verbatim');
  eq(goalCount(U, 'Ship the gateway'), 1, 'and writes nothing');
  eq(goalCreate(U, tU.id, 'k-1', { text: 'Other text' }), { ok: false, code: 'IDEMPOTENCY_MISMATCH' }, 'same key, different request: IDEMPOTENCY_MISMATCH');
  eq([goalCount(U, 'Other text'), idemRows(tU.id, 'k-1')], [0, 1], 'a mismatch writes nothing and keeps the original row');
  eq(goalCreate(U, tU2.id, 'k-1', { text: 'Ship the gateway' }).goal.id !== c1.goal.id, true, 'keys are scoped per token: the same key on a second token is a new request');
  eq(goalCreate(U, tU.id, 'k-1b', { text: 'Ship the gateway', horizon: 'this_week', note: 'first' }).goal.id !== c1.goal.id, true, 'a new key is a new request');
  // the tool name is part of the key space
  const hC = hashOf('goals.complete', c1.goal.id, true, c1.goal.updatedAt);
  eq(goalComplete(U, tU.id, 'k-1', c1.goal.id, true, c1.goal.updatedAt, hC).ok, true, 'the same key string under another tool is independent');
  // key and hash shape
  fails(() => service(goalCreateSql(U, tU.id, '', hashOf('x'), { text: 'x' })), /INVALID_INPUT/, 'empty key refused');
  fails(() => service(goalCreateSql(U, tU.id, 'k'.repeat(129), hashOf('x'), { text: 'x' })), /INVALID_INPUT/, 'oversized key refused');
  fails(() => service(goalCreateSql(U, tU.id, 'k-bad-hash', 'not-a-hash', { text: 'x' })), /INVALID_INPUT/, 'malformed hash refused');
  eq(idemRows(tU.id, 'k-bad-hash') + idemRows(tU.id, ''), 0, 'refused calls leave no row');
  // token owner mismatch on every write RPC
  for (const [name, sql] of [
    ['goal_create', goalCreateSql(V, tU.id, 'mm-1', hashOf('mm'), { text: 'x' })],
    ['goal_update', `SELECT public.agent_goal_update(${q(V)}, ${q(tU.id)}, 'mm-2', ${q(hashOf('mm'))}, ${q(c1.goal.id)}, now(), '{"text":"x"}')`],
    ['goal_complete', `SELECT public.agent_goal_complete(${q(V)}, ${q(tU.id)}, 'mm-3', ${q(hashOf('mm'))}, ${q(c1.goal.id)}, true, now())`],
    ['goal_place', `SELECT public.agent_goal_place(${q(V)}, ${q(tU.id)}, 'mm-4', ${q(hashOf('mm'))}, ${q(c1.goal.id)}, '2026-10-26', NULL, NULL, NULL, true)`],
    ['event_move', `SELECT public.agent_event_move(${q(V)}, ${q(tU.id)}, 'mm-5', ${q(hashOf('mm'))}, ${q(randomUUID())}, now(), '{"date":"2026-10-26"}')`],
    ['capture', `SELECT public.agent_capture(${q(V)}, ${q(tU.id)}, 'mm-6', ${q(hashOf('mm'))}, '{}', '{}')`]]) {
    fails(() => service(sql), /TOKEN_OWNER_MISMATCH/, `${name}: A's token with B's user is refused`);
  }
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE idem_key LIKE 'mm-%'`), 0, 'no mismatch left an idempotency row (nothing is replayed to the wrong user)');
  // replay is bound to the owner: a second user's token with the same key text has its own space
  eq(goalCreate(V, tV.id, 'k-1', { text: 'Ship the gateway' }).goal.id !== c1.goal.id, true, 'another user never sees a replay of this user\'s response');

  // 3.2 refusals leave no residue; the key is reusable afterwards.
  const foreign = goalCreate(V, tV.id, 'v-parent', { text: 'V parent goal' }).goal.id;
  const refused = goalCreate(U, tU.id, 'k-refuse', { text: 'Child of someone else', parent: foreign });
  eq(refused.ok === false && refused.code, 'NOT_FOUND', 'a parent owned by another user is NOT_FOUND');
  eq([idemRows(tU.id, 'k-refuse'), goalCount(U, 'Child of someone else')], [0, 0], 'a business refusal leaves neither a goal nor an idempotency row');
  eq(goalCreate(U, tU.id, 'k-refuse', { text: 'Child of someone else' }).ok, true, 'the same key works afterwards (no pending state)');
  const invalid = goalCreate(U, tU.id, 'k-invalid', { text: '   ' });
  eq([invalid.ok, invalid.code, idemRows(tU.id, 'k-invalid')], [false, 'INVALID_INPUT', 0], 'invalid input is a structured refusal and leaves no row');

  // 3.3 the 7-day window: an older row is a new request; prune removes old rows.
  db.sql(`UPDATE public.agent_idempotency SET created_at = now() - interval '8 days' WHERE token_id = ${q(tU.id)} AND idem_key = 'k-1' AND tool = 'pa.goals.create'`);
  const again = goalCreate(U, tU.id, 'k-1', { text: 'Ship the gateway', horizon: 'this_week', note: 'first' });
  ok(again.ok && again.goal.id !== c1.goal.id, 'after 7 days the same key is a new request');
  eq(db.sql(`SELECT count(*) || '/' || bool_and(created_at > now() - interval '1 minute') FROM public.agent_idempotency WHERE token_id = ${q(tU.id)} AND idem_key = 'k-1' AND tool = 'pa.goals.create'`), '1/true', 'the stale row was replaced, not duplicated');
  db.sql(`UPDATE public.agent_idempotency SET created_at = now() - interval '8 days' WHERE token_id = ${q(tU.id)} AND idem_key = 'k-1b'`);
  eq(service(`SELECT public.agent_gateway_prune()`).idempotency, 1, 'prune removes idempotency rows past 7 days');

  // 3.4 concurrency on one key (two real sessions).
  {
    const cases = [];
    const sess = (key, input, hash, tail) => session(asService(`BEGIN; ${goalCreateSql(U, tU.id, key, hash, input)}; SELECT pg_sleep(${tail}); ${tail > 0 ? 'COMMIT' : 'COMMIT'};`));
    // same key, same request: the second blocks behind the first, then replays its response
    const input = { text: 'Race goal' }, h = hashOf('race', input);
    const first = sess('race-1', input, h, 3);
    await sleep(700);
    const second = session(asService(goalCreateSql(U, tU.id, 'race-1', h, input)));
    const [r1, r2] = await Promise.all([first, second]);
    cases.push(['same key', r1, r2]);
    ok(r2.ms >= 1000, `the second session waited for the first (${r2.ms} ms)`);
    eq(firstLine(r2.out), firstLine(r1.out), 'and replayed the first response');
    eq([goalCount(U, 'Race goal'), idemRows(tU.id, 'race-1')], [1, 1], 'exactly one goal and one idempotency row');
    // same key, different request: blocks, then IDEMPOTENCY_MISMATCH
    const inputB = { text: 'Race goal B' };
    const f2 = sess('race-2', input, hashOf('race2', input), 3);
    await sleep(700);
    const s2 = session(asService(goalCreateSql(U, tU.id, 'race-2', hashOf('race2', inputB), inputB)));
    const [q1, q2] = await Promise.all([f2, s2]);
    ok(q2.ms >= 1000, `the mismatching session also waited (${q2.ms} ms)`);
    eq(firstLine(q2.out), { ok: false, code: 'IDEMPOTENCY_MISMATCH' }, 'and was told IDEMPOTENCY_MISMATCH');
    eq([goalCount(U, 'Race goal B'), idemRows(tU.id, 'race-2')], [0, 1], 'nothing was written for the mismatch');
    // the first session rolls back: no residue, the second session simply performs the write
    const f3 = session(asService(`BEGIN; ${goalCreateSql(U, tU.id, 'race-3', hashOf('race3'), { text: 'Rolled back' })}; SELECT pg_sleep(3); ROLLBACK;`));
    await sleep(700);
    const s3 = session(asService(goalCreateSql(U, tU.id, 'race-3', hashOf('race3'), { text: 'Rolled back' })));
    const [p1, p2] = await Promise.all([f3, s3]);
    ok(p2.ms >= 1000, `the second session waited for the rollback (${p2.ms} ms)`);
    eq(firstLine(p2.out).ok, true, 'and then performed the write itself');
    eq([goalCount(U, 'Rolled back'), idemRows(tU.id, 'race-3')], [1, 1], 'one goal, one row (the rolled-back attempt left nothing)');
    const f4 = await session(asService(`BEGIN; ${goalCreateSql(U, tU.id, 'race-4', hashOf('race4'), { text: 'Never committed' })}; ROLLBACK;`));
    eq(f4.code, 0, 'rollback session ran');
    eq([goalCount(U, 'Never committed'), idemRows(tU.id, 'race-4')], [0, 0], 'a rolled-back transaction leaves no pending row');
    // the first session is refused by the business rule: the row is gone, a different request on that key then proceeds
    const f5 = session(asService(`BEGIN; ${goalCreateSql(U, tU.id, 'race-5', hashOf('race5'), { text: 'Refused child', parent: foreign })}; SELECT pg_sleep(3); COMMIT;`));
    await sleep(700);
    const s5 = session(asService(goalCreateSql(U, tU.id, 'race-5', hashOf('race5b'), { text: 'After the refusal' })));
    const [m1, m2] = await Promise.all([f5, s5]);
    eq(firstLine(m1.out).code, 'NOT_FOUND', 'the first session was refused');
    eq([firstLine(m2.out).ok, goalCount(U, 'After the refusal')], [true, 1], 'the second session was not blocked by a pending state and was not told "mismatch"');
    // retry storm: eight sessions, one key, one effect
    const storm = await Promise.all(Array.from({ length: 8 }, () => session(asService(goalCreateSql(U, tU.id, 'storm-1', hashOf('storm'), { text: 'Storm goal' })))));
    eq(new Set(storm.map(s => firstLine(s.out).goal?.id)).size, 1, 'eight concurrent retries return one goal');
    eq([goalCount(U, 'Storm goal'), idemRows(tU.id, 'storm-1')], [1, 1], 'exactly one effect');
  }

  // 3.5 agent_goal_create validation and the stored row.
  let n = 0;
  const bad = (input, why) => { const r = goalCreate(U, tU.id, `bad-${n += 1}`, input); eq([r.ok, r.code], [false, 'INVALID_INPUT'], `goal_create refuses ${why}`); };
  bad({ text: '' }, 'empty text'); bad({ text: 'x'.repeat(501) }, 'text over 500 characters'); bad({ text: 'ok', horizon: 'someday' }, 'an unknown horizon');
  bad({ text: 'ok', target_date: '2026-13-40' }, 'an impossible date'); bad({ text: 'ok', target_date: 'tomorrow' }, 'a non-date'); bad({ text: 'ok', timezone: 'Mars/Olympus' }, 'an unknown timezone');
  bad({ text: 'ok', note: 'n'.repeat(2001) }, 'a note over 2000 characters');
  const nan = service(`SELECT public.agent_goal_create(${q(U)}, ${q(tU.id)}, 'nan-1', ${q(hashOf('nan'))}, 'ok', 'inbox', NULL, NULL, NULL, NULL, 'NaN'::numeric, NULL)`);
  eq([nan.ok, nan.code], [false, 'INVALID_INPUT'], 'NaN priority refused');
  const inf = service(`SELECT public.agent_goal_create(${q(U)}, ${q(tU.id)}, 'inf-1', ${q(hashOf('inf'))}, 'ok', 'inbox', NULL, 'infinity'::timestamptz, NULL, NULL, NULL, NULL)`);
  eq([inf.ok, inf.code], [false, 'INVALID_INPUT'], 'a non-finite due_at refused');
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE idem_key LIKE 'bad-%' OR idem_key IN ('nan-1', 'inf-1')`), 0, 'refused creates leave no rows');
  const full = goalCreate(U, tU.id, 'full-1', { text: '  Plan Q4  ', horizon: 'this_year', target_date: '2026-12-31', due_at: '2026-12-30T10:00:00Z', note: 'with parent', parent: c1.goal.id, priority: 7.5, timezone: 'America/New_York' });
  eq(full.ok, true, 'a full create succeeds');
  eq([full.goal.text, full.goal.column, full.goal.targetDate, full.goal.parentGoalId, full.goal.priorityScore, full.goal.timezone, full.goal.dueAt === null], ['Plan Q4', 'this_year', '2026-12-31', c1.goal.id, 7.5, 'America/New_York', false], 'all fields stored');
  eq(Date.parse(full.goal.dueAt), Date.parse('2026-12-30T10:00:00Z'), 'due_at stored as the instant given');
  const defaults = goalCreate(U, tU.id, 'def-1', { text: 'Defaults' });
  eq([defaults.goal.column, defaults.goal.timezone, defaults.goal.note, defaults.goal.targetDate, defaults.goal.pinnedPriority, defaults.goal.parentGoalId, defaults.goal.priorityScore], ['inbox', 'Asia/Shanghai', '', null, false, null, null], 'omitted fields take the page-service defaults (horizon inbox for the tool)');
  eq(Object.keys(defaults.goal).sort(), ['archived', 'archivedAt', 'color', 'column', 'createdAt', 'done', 'doneAt', 'dueAt', 'endAt', 'id', 'note', 'notionPageId', 'parentGoalId', 'pinnedPriority', 'priorityReason', 'priorityScore', 'rolloverPolicy', 'scheduledAt', 'startAt', 'status', 'targetDate', 'text', 'timezone', 'updatedAt'], 'goal wire keys are exactly rowToWireFormat\'s');
  // The RPC's horizon / status lists equal the domain constants (spec §4.2: copied list, compared here).
  const { GOAL_HORIZONS, GOAL_STATUSES } = await import('../../../packages/domain/src/values.js');
  for (const horizon of GOAL_HORIZONS) eq(goalCreate(U, tU.id, `hz-${horizon}`, { text: `H ${horizon}`, horizon }).goal.column, horizon, `horizon ${horizon} accepted`);
  eq(db.json(`SELECT to_jsonb(agent_gateway_private.goal_horizons())`), [...GOAL_HORIZONS], 'the RPC horizon list equals @osborn-pa/domain GOAL_HORIZONS');
  eq(db.json(`SELECT to_jsonb(agent_gateway_private.goal_work_statuses())`), GOAL_STATUSES.filter(s => s !== 'done'), 'the RPC work-status list is GOAL_STATUSES without done');

  // 3.6 agent_goal_update: optimistic concurrency, no completion semantics, never touches events.
  const g0 = goalCreate(U, tU.id, 'upd-g', { text: 'Update me', horizon: 'today' }).goal;
  const staleSince = g0.updatedAt;
  const fullPatch = { text: 'Updated', horizon: 'next_week', status: 'in_progress', note: 'n', priority_score: 3, pinned: true, target_date: '2026-11-02', due_at: '2026-11-03T08:00:00Z' };
  const u1 = goalUpdate(U, tU.id, 'upd-1', g0.id, g0.updatedAt, fullPatch);
  eq(u1.ok, true, 'update succeeds');
  eq([u1.goal.text, u1.goal.column, u1.goal.status, u1.goal.note, u1.goal.priorityScore, u1.goal.pinnedPriority, u1.goal.targetDate, u1.goal.rolloverPolicy], ['Updated', 'next_week', 'in_progress', 'n', 3, true, '2026-11-02', 'manual'], 'fields applied; a horizon change makes the rollover manual (updateGoal rule)');
  ok(u1.goal.updatedAt !== staleSince, 'updated_at advanced');
  eq(goalUpdate(U, tU.id, 'upd-2', g0.id, staleSince, { text: 'Stale write' }), { ok: false, code: 'STALE_UPDATE' }, 'a stale if_unmodified_since is STALE_UPDATE');
  eq(goalRow(g0.id).title, 'Updated', 'and wrote nothing');
  eq(idemRows(tU.id, 'upd-2'), 0, 'stale leaves no idempotency row');
  eq(goalUpdate(U, tU.id, 'upd-3', randomUUID(), staleSince, { text: 'x' }), { ok: false, code: 'NOT_FOUND' }, 'an unknown goal is NOT_FOUND');
  eq(goalUpdate(V, tV.id, 'upd-4', g0.id, u1.goal.updatedAt, { text: 'x' }), { ok: false, code: 'NOT_FOUND' }, 'another user\'s goal is NOT_FOUND (never STALE_UPDATE: existence is not revealed)');
  eq(goalUpdate(U, tU.id, 'upd-1', g0.id, g0.updatedAt, fullPatch), u1, 'a retry replays the first response even though the goal moved on');
  const cleared = goalUpdate(U, tU.id, 'upd-5', g0.id, u1.goal.updatedAt, { note: null, target_date: null, due_at: null, priority_score: null, pinned: false });
  eq([cleared.goal.note, cleared.goal.targetDate, cleared.goal.dueAt, cleared.goal.priorityScore, cleared.goal.pinnedPriority], ['', null, null, null, false], 'JSON null clears the optional fields');
  const cur = () => goalRow(g0.id).updated_at;
  for (const [patch, why] of [[{ done: true }, 'done: true'], [{ done: false }, 'done: false'], [{ status: 'done' }, 'status: done'], [{}, 'an empty patch'], [{ unknown: 1 }, 'an unknown key'], [{ text: 'ok', done_at: '2026-01-01' }, 'done_at'],
    [{ text: '' }, 'empty text'], [{ horizon: 'someday' }, 'an unknown horizon'], [{ status: 'finished' }, 'an unknown status'], [{ note: 5 }, 'a non-string note'], [{ pinned: 'yes' }, 'a non-boolean pinned'], [{ priority_score: 'high' }, 'a non-numeric priority'],
    [null, 'a non-object patch'], [[1], 'an array patch']]) {
    const r = goalUpdate(U, tU.id, `upd-bad-${n += 1}`, g0.id, cur(), patch);
    eq([r.ok, r.code], [false, 'INVALID_INPUT'], `goal_update refuses ${why}`);
  }
  eq(db.json(`SELECT jsonb_build_array(done, status) FROM public.goals WHERE id = ${q(g0.id)}`), [false, 'in_progress'], 'no refused patch touched completion state');
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE idem_key LIKE 'upd-bad-%'`), 0, 'refused patches leave no rows');
  // Linked events are never touched by an update (completion goes through goal_complete).
  const placed = place(U, tU.id, 'upd-place', g0.id, { date: '2026-11-04', time_start: '09:00', time_end: '10:00', timezone: 'Asia/Hong_Kong' });
  eq(placed.ok, true, 'goal placed on the calendar');
  const eventBefore = eventRow(placed.event.id);
  const u6 = goalUpdate(U, tU.id, 'upd-6', g0.id, cur(), { text: 'Renamed after placement', status: 'blocked' });
  eq(u6.ok, true, 'update of a linked goal');
  eq(eventRow(placed.event.id), eventBefore, 'the linked event row is byte-identical (title, status, updated_at)');

  // 3.7 agent_goal_complete: delegates to life_complete_command_core; complete -> reopen restores the work status.
  const doneGoal = goalCreate(U, tU.id, 'cmp-g', { text: 'Complete me', horizon: 'today' }).goal;
  const doneEvent = place(U, tU.id, 'cmp-p', doneGoal.id, { date: '2026-11-05', time_start: '14:00', timezone: 'Asia/Hong_Kong' });
  const inProgress = goalUpdate(U, tU.id, 'cmp-u', doneGoal.id, goalRow(doneGoal.id).updated_at, { status: 'in_progress' });
  eq(inProgress.goal.status, 'in_progress', 'work status set before completion');
  const cDone = goalComplete(U, tU.id, 'cmp-1', doneGoal.id, true, inProgress.goal.updatedAt);
  eq([cDone.ok, cDone.goal.done, cDone.goal.status, cDone.synced_events], [true, true, 'done', 1], 'complete: goal done, one linked event synced');
  ok(cDone.goal.doneAt !== null, 'done_at stamped');
  eq(db.json(`SELECT jsonb_build_array(done, status) FROM public.calendar_events WHERE id = ${q(doneEvent.event.id)}`), [true, 'done'], 'the linked event is done');
  eq(goalComplete(U, tU.id, 'cmp-1', doneGoal.id, true, inProgress.goal.updatedAt), cDone, 'a retry replays the first response');
  eq(goalComplete(U, tU.id, 'cmp-2', doneGoal.id, false, inProgress.goal.updatedAt), { ok: false, code: 'STALE_UPDATE' }, 'a stale version is STALE_UPDATE (the core\'s VERSION_CONFLICT)');
  eq(idemRows(tU.id, 'cmp-2'), 0, 'and leaves no idempotency row');
  eq(db.json(`SELECT jsonb_build_array(done, status) FROM public.goals WHERE id = ${q(doneGoal.id)}`), [true, 'done'], 'a refused reopen changed nothing');
  const reopened = goalComplete(U, tU.id, 'cmp-3', doneGoal.id, false, cDone.goal.updatedAt);
  eq([reopened.ok, reopened.goal.done, reopened.goal.status, reopened.goal.doneAt, reopened.synced_events], [true, false, 'in_progress', null, 1], 'reopen: back to the prior WORK status, done_at cleared, event synced');
  eq(db.json(`SELECT jsonb_build_array(done, status) FROM public.calendar_events WHERE id = ${q(doneEvent.event.id)}`), [false, 'scheduled'], 'the linked event is scheduled again');
  eq(goalComplete(U, tU.id, 'cmp-4', randomUUID(), true, reopened.goal.updatedAt), { ok: false, code: 'NOT_FOUND' }, 'unknown goal: NOT_FOUND');
  eq(goalComplete(V, tV.id, 'cmp-5', doneGoal.id, true, reopened.goal.updatedAt), { ok: false, code: 'NOT_FOUND' }, 'another user\'s goal: NOT_FOUND');
  eq(db.json(`SELECT jsonb_build_array(done, status) FROM public.goals WHERE id = ${q(doneGoal.id)}`), [false, 'in_progress'], 'and it was not touched');
  const unlinked = place(U, tU.id, 'cmp-p2', doneGoal.id, { date: '2026-11-06', time_start: '08:00', timezone: 'Asia/Hong_Kong', sync: false });
  const afterSecond = goalRow(doneGoal.id).updated_at;
  const syncOff = goalComplete(U, tU.id, 'cmp-6', doneGoal.id, true, afterSecond);
  eq(syncOff.synced_events, 1, 'only the sync_completion link is followed (the sync:false event is not counted)');
  eq(eventRow(unlinked.event.id).done, false, 'the sync:false event stays open');
  for (const [done, since, why] of [[null, afterSecond, 'a NULL done'], [true, null, 'a missing if_unmodified_since']]) {
    const r = service(`SELECT public.agent_goal_complete(${q(U)}, ${q(tU.id)}, 'cmp-bad-${n += 1}', ${q(hashOf('cb', n))}, ${q(doneGoal.id)}::uuid, ${done === null ? 'NULL' : done}, ${since ? `${q(since)}::timestamptz` : 'NULL::timestamptz'})`);
    eq([r.ok, r.code], [false, 'INVALID_INPUT'], `goal_complete refuses ${why}`);
  }

  // 3.8 agent_goal_place: one transaction, PostgreSQL's zone arithmetic, owner checks, validation.
  const pg = db.json(`SELECT to_jsonb(g) FROM public.goals g WHERE id = ${q(g0.id)}`);
  const p1 = place(U, tU.id, 'pl-1', g0.id, { date: '2026-11-10', time_start: '09:30', time_end: '10:15', timezone: 'Asia/Hong_Kong' });
  eq([p1.ok, p1.goal_id, p1.event.title, p1.event.date, p1.event.timeStart, p1.event.timeEnd, p1.event.timezone, p1.event.category, p1.event.status, p1.event.done], [true, g0.id, pg.title, '2026-11-10', '09:30', '10:15', 'Asia/Hong_Kong', 'work', 'scheduled', false], 'event created from the goal');
  eq(db.json(`SELECT jsonb_build_array(start_at AT TIME ZONE 'UTC', end_at AT TIME ZONE 'UTC', source_channel, user_id) FROM public.calendar_events WHERE id = ${q(p1.event.id)}`), ['2026-11-10T01:30:00', '2026-11-10T02:15:00', 'agent', U], 'start/end are the Hong Kong wall clock (UTC+8) converted by PostgreSQL');
  eq(db.json(`SELECT jsonb_build_array(goal_id, link_type, sync_completion, user_id, id) FROM public.goal_event_links WHERE event_id = ${q(p1.event.id)}`), [g0.id, 'scheduled_for', true, U, p1.link_id], 'one scheduled_for link, sync_completion defaults to true');
  eq(place(U, tU.id, 'pl-1', g0.id, { date: '2026-11-10', time_start: '09:30', time_end: '10:15', timezone: 'Asia/Hong_Kong' }), p1, 'retry replays');
  eq(count(`SELECT count(*) FROM public.calendar_events WHERE user_id = ${q(U)} AND title = ${q(pg.title)} AND date = '2026-11-10'`), 1, 'and creates no second event');
  const allDay = place(U, tU.id, 'pl-2', g0.id, { date: '2026-11-11', sync: false });
  eq([allDay.event.timeStart, allDay.event.timeEnd, allDay.event.timezone], [null, null, 'Asia/Shanghai'], 'no time -> an all-day style event; the timezone defaults to the goal\'s');
  eq(db.json(`SELECT to_jsonb(sync_completion) FROM public.goal_event_links WHERE id = ${q(allDay.link_id)}`), false, 'sync_completion:false is stored');
  eq(place(V, tV.id, 'pl-3', g0.id, { date: '2026-11-12' }), { ok: false, code: 'NOT_FOUND' }, 'a goal owned by another user is NOT_FOUND');
  eq(place(U, tU.id, 'pl-4', randomUUID(), { date: '2026-11-12' }), { ok: false, code: 'NOT_FOUND' }, 'an unknown goal is NOT_FOUND');
  eq(count(`SELECT count(*) FROM public.calendar_events WHERE user_id = ${q(V)}`), 0, 'and no event was created for the other user');
  for (const [input, why] of [[{ date: '2026-02-30' }, 'an impossible date'], [{ date: 'next monday' }, 'a non-date'], [{ date: '2026-11-12', time_start: '25:00' }, 'an invalid hour'], [{ date: '2026-11-12', time_start: '9:5' }, 'a malformed time'],
    [{ date: '2026-11-12', time_start: '10:00', time_end: '10:00' }, 'an end equal to the start'], [{ date: '2026-11-12', time_start: '10:00', time_end: '09:00' }, 'an end before the start'],
    [{ date: '2026-11-12', timezone: 'Mars/Olympus' }, 'an unknown timezone'], [{ date: '2026-11-12', timezone: 'UTC+3' }, 'a POSIX-style zone'], [{}, 'a missing date']]) {
    const r = place(U, tU.id, `pl-bad-${n += 1}`, g0.id, input);
    eq([r.ok, r.code], [false, 'INVALID_INPUT'], `goal_place refuses ${why}`);
  }
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE idem_key LIKE 'pl-bad-%' OR idem_key IN ('pl-3', 'pl-4')`), 0, 'refused placements leave no rows');
  // atomicity: when the link insert fails, the event goes with it (the JS version deleted it by hand)
  const poison = goalCreate(U, tU.id, 'pl-poison-g', { text: 'poison goal' }).goal;
  db.sql(`CREATE FUNCTION public.zz_agent_test_poison() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'POISON_LINK'; END $$;
    CREATE TRIGGER zz_agent_test_poison BEFORE INSERT ON public.goal_event_links FOR EACH ROW WHEN (NEW.goal_id = ${q(poison.id)}) EXECUTE FUNCTION public.zz_agent_test_poison()`);
  fails(() => place(U, tU.id, 'pl-poison', poison.id, { date: '2026-11-20', time_start: '09:00' }), /POISON_LINK/, 'a failing link insert raises');
  db.sql(`DROP TRIGGER zz_agent_test_poison ON public.goal_event_links; DROP FUNCTION public.zz_agent_test_poison()`);
  eq([count(`SELECT count(*) FROM public.calendar_events WHERE user_id = ${q(U)} AND date = '2026-11-20'`), idemRows(tU.id, 'pl-poison')], [0, 0], 'the event insert and the idempotency row rolled back with it');

  // 3.9 agent_event_move: local wall clock kept, null clears end, PostgreSQL decides DST.
  const mk = (key, input) => place(U, tU.id, key, g0.id, input);
  const m0 = mk('mv-0', { date: '2026-03-02', time_start: '09:00', time_end: '10:30', timezone: 'America/New_York' });
  eq(db.json(`SELECT jsonb_build_array(start_at AT TIME ZONE 'UTC', end_at AT TIME ZONE 'UTC') FROM public.calendar_events WHERE id = ${q(m0.event.id)}`), ['2026-03-02T14:00:00', '2026-03-02T15:30:00'], 'fixture: 09:00-10:30 EST');
  const m1Since = eventRow(m0.event.id).updated_at;
  const m1 = move(U, tU.id, 'mv-1', m0.event.id, m1Since, { date: '2026-03-10' });
  eq([m1.ok, m1.event.date, m1.event.timeStart, m1.event.timeEnd, m1.event.timezone], [true, '2026-03-10', '09:00', '10:30', 'America/New_York'], 'a date-only move keeps the local wall clock');
  eq(db.json(`SELECT jsonb_build_array(start_at AT TIME ZONE 'UTC', end_at AT TIME ZONE 'UTC') FROM public.calendar_events WHERE id = ${q(m0.event.id)}`), ['2026-03-10T13:00:00', '2026-03-10T14:30:00'], 'across the DST switch the instants shift by an hour (09:00 EDT = 13:00Z)');
  const m2 = move(U, tU.id, 'mv-2', m0.event.id, m1.event.updatedAt, { time_end: null });
  eq([m2.ok, m2.event.timeStart, m2.event.timeEnd], [true, '09:00', null], 'null clears end_at');
  eq(db.sql(`SELECT end_at IS NULL FROM public.calendar_events WHERE id = ${q(m0.event.id)}`), 't', 'end_at is NULL in the row');
  const m3 = move(U, tU.id, 'mv-3', m0.event.id, m2.event.updatedAt, { time_start: '11:00', time_end: '12:00' });
  eq([m3.event.timeStart, m3.event.timeEnd], ['11:00', '12:00'], 'times replace the local clock');
  const m4 = move(U, tU.id, 'mv-4', m0.event.id, m3.event.updatedAt, { timezone: 'Europe/London' });
  eq([m4.event.timezone, m4.event.timeStart, m4.event.timeEnd, m4.event.date], ['Europe/London', '11:00', '12:00', '2026-03-10'], 'a timezone change keeps the local wall clock');
  eq(db.json(`SELECT to_jsonb(start_at AT TIME ZONE 'UTC') FROM public.calendar_events WHERE id = ${q(m0.event.id)}`), '2026-03-10T11:00:00', 'and recomputes the instant (London is on GMT)');
  eq(move(U, tU.id, 'mv-5', m0.event.id, m1.event.updatedAt, { date: '2026-03-11' }), { ok: false, code: 'STALE_UPDATE' }, 'a stale version is STALE_UPDATE');
  eq(move(U, tU.id, 'mv-6', randomUUID(), m4.event.updatedAt, { date: '2026-03-11' }), { ok: false, code: 'NOT_FOUND' }, 'unknown event: NOT_FOUND');
  eq(move(V, tV.id, 'mv-7', m0.event.id, m4.event.updatedAt, { date: '2026-03-11' }), { ok: false, code: 'NOT_FOUND' }, 'another user\'s event: NOT_FOUND');
  const moveFixtureRow = eventRow(m0.event.id);
  for (const [patch, why] of [[{}, 'a patch with no known key'], [{ title: 'rename' }, 'an unknown key'], [{ date: '2026-02-31' }, 'an impossible date'], [{ time_start: '24:00' }, 'an invalid time'], [{ time_start: null }, 'a null start'],
    [{ timezone: 'Mars/Olympus' }, 'an unknown zone'], [{ time_start: '12:00', time_end: '11:00' }, 'an end before the start'], [{ time_end: '09:00' }, 'an end before the kept start'], [null, 'a non-object patch']]) {
    const r = move(U, tU.id, `mv-bad-${n += 1}`, m0.event.id, eventRow(m0.event.id).updated_at, patch);
    eq([r.ok, r.code], [false, 'INVALID_INPUT'], `event_move refuses ${why}`);
  }
  eq(eventRow(m0.event.id), moveFixtureRow, 'refused moves changed nothing');
  eq(move(U, tU.id, 'mv-1', m0.event.id, m1Since, { date: '2026-03-10' }), m1, 'replay of a move returns the first response');
  // move does not touch completion state
  const doneMove = place(U, tU.id, 'mv-d', doneGoal.id, { date: '2026-12-01', time_start: '09:00', timezone: 'Asia/Hong_Kong' });
  db.sql(`UPDATE public.calendar_events SET done = true, status = 'done' WHERE id = ${q(doneMove.event.id)}`);
  const movedDone = move(U, tU.id, 'mv-d2', doneMove.event.id, eventRow(doneMove.event.id).updated_at, { date: '2026-12-02' });
  eq([movedDone.event.done, movedDone.event.status], [true, 'done'], 'a move keeps done / status');
  // DST: PostgreSQL's resolution of local times that do not exist or occur twice is recorded here (spec r7 P2-4).
  const ny = mk('dst-0', { date: '2026-03-07', time_start: '02:30', timezone: 'America/New_York' });
  const dstGap = move(U, tU.id, 'dst-1', ny.event.id, eventRow(ny.event.id).updated_at, { date: '2026-03-08' });
  eq(db.json(`SELECT to_jsonb(start_at AT TIME ZONE 'UTC') FROM public.calendar_events WHERE id = ${q(ny.event.id)}`), '2026-03-08T07:30:00', 'spring gap: 02:30 on 2026-03-08 does not exist; PostgreSQL reads it as EST = 07:30Z (the page-side UTC-noon offset would give 06:30Z)');
  eq(dstGap.event.timeStart, '03:30', 'which is 03:30 EDT on the wall clock');
  const nyFall = mk('dst-2', { date: '2026-10-31', time_start: '01:30', timezone: 'America/New_York' });
  move(U, tU.id, 'dst-3', nyFall.event.id, eventRow(nyFall.event.id).updated_at, { date: '2026-11-01' });
  eq(db.json(`SELECT to_jsonb(start_at AT TIME ZONE 'UTC') FROM public.calendar_events WHERE id = ${q(nyFall.event.id)}`), '2026-11-01T06:30:00', 'autumn overlap: 01:30 on 2026-11-01 occurs twice; PostgreSQL picks the second (EST) = 06:30Z');

  // 3.10 agent_capture: single transaction around knowledge_capture_legacy; retries replay the first response.
  const envelope = (type, content, epoch = 1) => parseCapture({ type, content, channel: 'agent', capture: {
    contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: epoch, captured_at: new Date().toISOString(), capture_timezone: 'UTC', intent: 'import', processing_mode: 'async' } });
  const OPTIONS = { strategy: 'auto', title: null, external: null };
  const captureCall = (u, t, key, cap, hash, options = OPTIONS) => service(`SELECT public.agent_capture(${q(u)}, ${q(t)}, ${q(key)}, ${q(hash)}, ${qj(cap)}, ${qj(options)})`);
  const capHash = (type, content, title = null) => hashOf('knowledge.save', type, content, title);
  const items = user => count(`SELECT count(*) FROM public.content_item WHERE user_id = ${q(user)}`);
  const receipts = user => count(`SELECT count(*) FROM public.knowledge_capture_receipt WHERE user_id = ${q(user)}`);
  const url1 = `https://synthetic.test/agent/${tag()}?utm_source=x&id=7`;
  const env1 = envelope('url', url1);
  eq(db.json(`SELECT jsonb_agg(agent_gateway_private.tz_valid(tz) ORDER BY n)
    FROM unnest(ARRAY['UTC','Asia/Shanghai','America/New_York','Etc/GMT+5','Not/AZone','utc','',NULL]) WITH ORDINALITY z(tz,n)`),
  [true, true, true, true, false, false, false, false], 'gateway defaults and catalog fallback retain exact timezone semantics');
  fails(() => captureCall(U, tU.id, 'bad-timezone', { ...env1, effective_timezone: 'No/SuchZone' }, capHash('url', url1)),
    /INVALID_CAPTURE: time/, 'invalid capture timezone fails before writing');
  const s1 = captureCall(U, tU.id, 'cap-1', env1, capHash('url', url1), { strategy: 'auto', title: 'Agent title', external: null });
  eq([s1.ok, s1.status, typeof s1.item_id, typeof s1.canonical_id, s1.title], [true, 'queued', 'string', 'string', 'Agent title'], 'a new URL is queued');
  eq(Object.keys(s1).sort(), ['canonical_id', 'canonical_path', 'canonical_url', 'deep_links', 'item_id', 'materialization', 'ok', 'saved_at', 'status', 'title'], 'the stored response is a bounded projection');
  eq(s1.deep_links, { web_reader: `/knowledge/reader?item=${s1.item_id}`, source_url: s1.canonical_url }, 'deep links: reader path and source URL only');
  eq(s1.canonical_url, url1.replace('utm_source=x&', ''), 'canonical URL is the normalized one');
  const row1 = db.json(`SELECT to_jsonb(i) FROM public.agent_idempotency i WHERE token_id = ${q(tU.id)} AND idem_key = 'cap-1'`);
  eq([row1.tool, row1.http_status, row1.response], ['pa.knowledge.save', 200, s1], 'the response is stored with the capture');
  ok(row1.client_event_uuid && row1.client_event_uuid !== env1.client_event_uuid, 'the receipt event id is generated in the database, not taken from the envelope');
  eq(count(`SELECT count(*) FROM public.knowledge_capture_receipt WHERE user_id = ${q(U)} AND client_event_uuid = ${q(row1.client_event_uuid)}`), 1, 'and it is the one the canonical receipt carries');
  eq(count(`SELECT count(*) FROM public.knowledge_capture_receipt WHERE user_id = ${q(U)} AND client_event_uuid = ${q(env1.client_event_uuid)}`), 0, 'the placeholder from the envelope is ignored');
  // A crash retry builds a NEW envelope (new captured_at and event id) but the same logical request.
  await sleep(1100);
  const retry = captureCall(U, tU.id, 'cap-1', envelope('url', url1), capHash('url', url1), { strategy: 'auto', title: 'Agent title', external: null });
  eq(retry, s1, 'the retry replays the first response (status queued, not duplicate)');
  eq([items(U), receipts(U)], [1, 1], 'and neither the retry\'s envelope nor its event id reached the canonical layer');
  const dup = captureCall(U, tU.id, 'cap-2', envelope('url', url1), capHash('url', url1));
  eq([dup.ok, dup.status, dup.item_id, dup.canonical_id], [true, 'duplicate', s1.item_id, s1.canonical_id], 'a different key for the same URL is a genuine duplicate of the same item');
  eq(captureCall(U, tU.id, 'cap-1', envelope('url', url1), capHash('url', url1 + 'x')), { ok: false, code: 'IDEMPOTENCY_MISMATCH' }, 'same key, different request: mismatch');
  const txt = captureCall(U, tU.id, 'cap-3', envelope('text', 'a note about agents'), capHash('text', 'a note about agents'));
  eq([txt.ok, txt.status, txt.canonical_url], [true, 'queued', null], 'text is saved too (no source URL)');
  // 8192-character URL: the projection is bounded but the long URL is kept whole and the stored response is within its limit
  const long = `https://synthetic.test/${'p'.repeat(8192 - 'https://synthetic.test/'.length)}`;
  eq(long.length, 8192, 'fixture length');
  const l1 = captureCall(U, tU.id, 'cap-long', envelope('url', long), capHash('url', long));
  eq([l1.ok, l1.status, l1.canonical_url.length, l1.deep_links.source_url.length], [true, 'queued', 8192, 8192], 'an 8192-character URL is accepted, nothing rolls back');
  ok(count(`SELECT pg_column_size(response) FROM public.agent_idempotency WHERE token_id = ${q(tU.id)} AND idem_key = 'cap-long'`) <= 65536, 'the stored response fits its CHECK');
  eq(captureCall(U, tU.id, 'cap-long', envelope('url', long), capHash('url', long)), l1, 'and its retry replays');
  // refusals from the canonical layer: no row, no item
  const wrongEpoch = captureCall(U, tU.id, 'cap-epoch', envelope('url', `${url1}#x2`, 99), capHash('url', 'epoch'));
  eq([wrongEpoch.ok, wrongEpoch.code, idemRows(tU.id, 'cap-epoch')], [false, 'CAPTURE_EPOCH_CHANGED', 0], 'a canonical refusal is returned structured and leaves no idempotency row');
  fails(() => captureCall(U, tU.id, 'cap-invalid', { type: 'url' }, capHash('url', 'x')), /INVALID_LEGACY_CAPTURE|INVALID_INPUT/, 'a malformed envelope raises');
  eq(idemRows(tU.id, 'cap-invalid'), 0, 'and leaves nothing');
  for (const [options, why] of [[{ strategy: 'overwrite', title: null, external: null }, 'strategy overwrite'], [{ strategy: 'auto', title: null, external: { id: 'x' } }, 'an external id'], [{ strategy: 'auto', surprise: 1 }, 'an unknown option'], [[], 'non-object options']]) {
    const r = captureCall(U, tU.id, `cap-opt-${n += 1}`, envelope('url', `https://synthetic.test/opt/${n}`), capHash('url', `opt${n}`), options);
    eq([r.ok, r.code], [false, 'INVALID_INPUT'], `agent_capture refuses ${why}`);
  }
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE idem_key LIKE 'cap-opt-%'`), 0, 'refused options leave no rows');
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE tool = 'pa.knowledge.save' AND client_event_uuid IS NULL`), 0, 'every capture row carries its generated event id');
  eq(items(V), 0, 'nothing leaked to another user');

  // An event whose stored zone PostgreSQL does not know cannot be read: refused unless the caller restates zone and times.
  const odd = mk('odd-0', { date: '2026-12-10', time_start: '10:00', time_end: '11:00', timezone: 'America/New_York' });
  db.sql(`UPDATE public.calendar_events SET timezone = 'Mars/Phobos' WHERE id = ${q(odd.event.id)}`);
  const oddSince = () => eventRow(odd.event.id).updated_at;
  eq(move(U, tU.id, 'odd-1', odd.event.id, oddSince(), { date: '2026-12-11' }).code, 'INVALID_INPUT', 'a move that must read an unknown stored zone is refused');
  eq(move(U, tU.id, 'odd-2', odd.event.id, oddSince(), { timezone: 'Asia/Tokyo' }).code, 'INVALID_INPUT', 'restating only the zone is not enough');
  const oddFixed = move(U, tU.id, 'odd-3', odd.event.id, oddSince(), { timezone: 'Asia/Tokyo', time_start: '10:00', time_end: '11:00' });
  eq([oddFixed.ok, oddFixed.event.timezone, oddFixed.event.timeStart, oddFixed.event.timeEnd, oddFixed.event.date], [true, 'Asia/Tokyo', '10:00', '11:00', '2026-12-10'], 'restating zone and times repairs it');

  // ── 4. parity with the page services (real PostgREST + supabase-js, the JS the RPCs must be SQL-equivalent to) ───────────
  const supabase = await startLocalSupabase({ database: db.name });
  try {
    Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_SERVICE_ROLE_KEY: supabase.serviceKey, SUPABASE_ANON_KEY: supabase.anonKey });
    const goalsJs = await import('../app/api/lib/services/canonical-goals.js');
    const scheduleJs = await import('../app/api/lib/services/canonical-schedule.js');
    const linksJs = await import('../app/api/lib/services/canonical-life-links.js');
    const strip = (wire, extra = []) => { const copy = { ...wire }; for (const k of ['id', 'createdAt', 'updatedAt', ...extra]) delete copy[k]; return copy; };
    const instant = value => (value === null ? null : Date.parse(value));
    const normGoal = w => ({ ...strip(w), dueAt: instant(w.dueAt), scheduledAt: instant(w.scheduledAt), startAt: instant(w.startAt), endAt: instant(w.endAt), doneAt: instant(w.doneAt), archivedAt: instant(w.archivedAt) });
    // 4.1 wire format: the RPC's JSON equals rowToWireFormat applied to the stored row (goals and events)
    const wireOf = id => ({ ...goalsJs.rowToWireFormat(goalRow(id)) });
    const normalize = w => JSON.parse(JSON.stringify(w));
    eq(normalize(wireOf(full.goal.id)), normalize(full.goal), 'goal: the RPC wire format equals rowToWireFormat(row)');
    eq(normalize(wireOf(u6.goal.id)), normalize(u6.goal), 'goal after update: wire format equals rowToWireFormat(row)');
    eq(normalize(scheduleJs.rowToWireFormat(eventRow(p1.event.id))), normalize(p1.event), 'event: the RPC wire format equals rowToWireFormat(row)');
    eq(normalize(scheduleJs.rowToWireFormat(eventRow(allDay.event.id))), normalize(allDay.event), 'event without times: wire format equals rowToWireFormat(row)');
    eq(normalize(scheduleJs.rowToWireFormat(eventRow(m0.event.id))), normalize(m4.event), 'event after moves: wire format equals rowToWireFormat(row)');
    // 4.2 create: same input through createGoal (JS service over PostgREST) and the RPC -> same row apart from ids, timestamps and channel
    const input = { text: 'Parity goal', horizon: 'this_month', note: 'parity note', target_date: '2026-11-30', due_at: '2026-11-29T10:00:00Z', priority: 4, timezone: 'Asia/Hong_Kong' };
    const jsGoal = await goalsJs.createGoal({ text: input.text, column: input.horizon, note: input.note, targetDate: input.target_date, dueAt: input.due_at, priorityScore: input.priority, timezone: input.timezone, source: 'agent' }, { userId: U });
    const rpcGoal = goalCreate(U, tU.id, 'par-1', input).goal;
    eq(normGoal(rpcGoal), normGoal(jsGoal), 'createGoal and agent_goal_create write the same goal');
    eq(db.json(`SELECT jsonb_build_array(source_channel, rollover_policy, status, done) FROM public.goals WHERE id = ${q(jsGoal.id)}`), db.json(`SELECT jsonb_build_array(source_channel, rollover_policy, status, done) FROM public.goals WHERE id = ${q(rpcGoal.id)}`), 'including channel, rollover policy and status');
    // 4.3 update (column patch, with the precondition) -> same row
    const patchJs = { text: 'Parity renamed', column: 'next_month', status: 'blocked', note: 'edited', priorityScore: 9, pinnedPriority: true, targetDate: '2026-12-05', dueAt: '2026-12-04T09:00:00Z' };
    const jsU = await goalsJs.updateGoal(jsGoal.id, { ...patchJs, ifUnmodifiedSince: jsGoal.updatedAt }, { userId: U, scopeReads: true });
    const rpcU = goalUpdate(U, tU.id, 'par-2', rpcGoal.id, rpcGoal.updatedAt, { text: patchJs.text, horizon: patchJs.column, status: patchJs.status, note: patchJs.note, priority_score: patchJs.priorityScore, pinned: true, target_date: patchJs.targetDate, due_at: patchJs.dueAt }).goal;
    eq(normGoal(rpcU), normGoal(jsU), 'updateGoal and agent_goal_update write the same goal (horizon change makes the rollover manual in both)');
    // 4.4 place -> same event, same link, same instants (a day away from any DST switch)
    const placeInput = { date: '2026-11-13', time_start: '08:45', time_end: '09:45', timezone: 'Asia/Hong_Kong' };
    const jsPlace = await linksJs.linkCanonicalGoalToEvent({ goal_id: jsGoal.id, event: { date: placeInput.date, time_start: placeInput.time_start, time_end: placeInput.time_end, timezone: placeInput.timezone }, sync_completion: true, source: 'agent' }, { userId: U });
    const rpcPlace = place(U, tU.id, 'par-3', rpcGoal.id, placeInput);
    const evRow = id => db.json(`SELECT jsonb_build_array(start_at, end_at, date, timezone, category, status, source_channel, title) FROM public.calendar_events WHERE id = ${q(id)}`);
    const norm = ([s, e, ...rest]) => [Date.parse(s), Date.parse(e), ...rest];
    eq(norm(evRow(rpcPlace.event.id)).slice(0, 7), norm(evRow(jsPlace.event.id)).slice(0, 7), 'linkCanonicalGoalToEvent and agent_goal_place write the same event (instants, date, zone, category, status, channel)');
    eq(strip(rpcPlace.event, ['title']), strip(jsPlace.event, ['title']), 'with the same wire format');
    const linkShape = id => db.json(`SELECT jsonb_build_array(link_type, sync_completion) FROM public.goal_event_links WHERE event_id = ${q(id)}`);
    eq(linkShape(rpcPlace.event.id), linkShape(jsPlace.event.id), 'and the same link');
    // 4.5 move (away from DST) -> the JS updateScheduleItem and agent_event_move agree
    const jsMove = await scheduleJs.updateScheduleItem(jsPlace.event.id, { date: '2026-11-16', timeStart: '10:00', timeEnd: '11:00' }, { userId: U, scopeReads: true });
    const rpcMove = move(U, tU.id, 'par-4', rpcPlace.event.id, rpcPlace.event.updatedAt, { date: '2026-11-16', time_start: '10:00', time_end: '11:00' }).event;
    eq(strip(rpcMove, ['title']), strip(jsMove, ['title']), 'updateScheduleItem and agent_event_move agree on a date + time move');
    eq(norm(evRow(rpcMove.id)).slice(0, 2), norm(evRow(jsMove.id)).slice(0, 2), 'down to the stored instants');
    // 4.6 the call convention the gateway will use: supabase-js .rpc over PostgREST (named JSON parameters, defaults, arrays, numbers).
    const { createClient } = await import('@supabase/supabase-js');
    const client = key => createClient(supabase.url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const serviceClient = client(supabase.serviceKey);
    const sessionClient = createClient(supabase.url, supabase.anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${supabase.userToken(U, 'u@synthetic.test')}` } } });
    const viaRest = await sessionClient.rpc('issue_api_token', { p_kind: 'agent', p_label: 'rest', p_scopes: ['life:read', 'knowledge:read'], p_expires_in_seconds: 7200 });
    eq([viaRest.error, viaRest.data?.ok, viaRest.data?.scopes], [null, true, ['knowledge:read', 'life:read']], 'issue_api_token (agent) works through PostgREST with an array and an integer');
    const twoArgs = await sessionClient.rpc('issue_api_token', { p_kind: 'clipper', p_label: 'rest' });
    eq([twoArgs.error, twoArgs.data?.ok, twoArgs.data?.kind], [null, true, 'clipper'], 'the existing two-argument call (defaults) still works through PostgREST');
    const created = await serviceClient.rpc('agent_goal_create', { p_user: U, p_token: tU.id, p_key: 'rest-1', p_hash: hashOf('rest'), p_text: 'Via PostgREST', p_horizon: 'today',
      p_target_date: null, p_due_at: null, p_note: null, p_parent_goal_id: null, p_priority_score: 2.5, p_timezone: null });
    eq([created.error, created.data?.ok, created.data?.goal?.priorityScore], [null, true, 2.5], 'a write RPC works through PostgREST');
    const replayed = await serviceClient.rpc('agent_goal_create', { p_user: U, p_token: tU.id, p_key: 'rest-1', p_hash: hashOf('rest'), p_text: 'Via PostgREST', p_horizon: 'today',
      p_target_date: null, p_due_at: null, p_note: null, p_parent_goal_id: null, p_priority_score: 2.5, p_timezone: null });
    eq(replayed.data, created.data, 'and replays through PostgREST');
    const mismatch = await serviceClient.rpc('agent_call_observe', { p_user: V, p_token: tU.id, p_tool: 'pa.x', p_ok: true, p_code: null, p_duration_ms: 1 });
    eq([mismatch.error?.code, mismatch.error?.message], ['42501', 'TOKEN_OWNER_MISMATCH'], 'an owner mismatch surfaces as SQLSTATE 42501 TOKEN_OWNER_MISMATCH');
    const forbidden = await sessionClient.rpc('agent_goal_create', { p_user: U, p_token: tU.id, p_key: 'rest-2', p_hash: hashOf('rest2'), p_text: 'Nope', p_horizon: 'today',
      p_target_date: null, p_due_at: null, p_note: null, p_parent_goal_id: null, p_priority_score: null, p_timezone: null });
    ok(forbidden.error && /permission denied/.test(forbidden.error.message), 'a signed-in browser session cannot call a gateway RPC');
    const listed = await sessionClient.from('api_tokens').select('id, scopes, expires_at').eq('kind', 'agent');
    ok(!listed.error && listed.data.length >= 1 && listed.data.every(r => Array.isArray(r.scopes) && typeof r.expires_at === 'string'), 'the settings page can read its own agent rows (scopes, expires_at) through RLS');
    const logRows = await sessionClient.from('agent_call_log').select('id', { count: 'exact', head: true }).eq('user_id', U);
    ok(!logRows.error && Number.isInteger(logRows.count), 'and count its own call-log rows (head count, as the settings handler does)');

    // 4.7 package G-b: the gateway itself (resolveAgentPrincipal -> invokeTool -> the real services and RPCs) over PostgREST.
    // Mocked unit tests cannot see a wrong RPC parameter name or a service query the real schema rejects; this can.
    const { resolveAgentPrincipal } = await import('../app/api/lib/agent-gateway/principal.js');
    const { invokeTool } = await import('../app/api/lib/agent-gateway/invoke.js');
    for (const feature of ['life_completion', 'knowledge_reader', 'knowledge_capture']) {
      db.sql(`INSERT INTO public.feature_grant(user_id, feature) VALUES (${q(U)}, ${q(feature)}) ON CONFLICT DO NOTHING`);
    }
    const pending = [];
    const principalOf = token => resolveAgentPrincipal(new Request('https://pa.local/api/mcp', { headers: { authorization: `Bearer ${token}` } }));
    const callTool = (principal, name, args) => invokeTool(principal, name, args, { schedule: fn => { pending.push(fn()); } });
    const pU = await principalOf(tU.token), pV = await principalOf(tV.token);
    eq([pU.ok, pU.userId, pU.tokenId, pU.scopes.length], [true, U, tU.id, 4], 'gateway: a live agent token resolves to its user over PostgREST');
    eq((await principalOf(clip.token)).status, 401, 'gateway: a clipper token is 401');
    eq((await principalOf(randomBytes(32).toString('base64url'))).status, 401, 'gateway: an unknown token is 401');
    eq((await callTool(pU, 'pa.whoami', {})).result.user_id, U, 'gateway: whoami');
    // goals: create (idempotent), list is write-free and shows the virtual rollover
    const gk = `gw-${tag()}`;
    const gc = await callTool(pU, 'pa.goals.create', { text: 'Gateway goal', horizon: 'tomorrow', note: 'n', idempotency_key: gk });
    eq([gc.ok, gc.result.goal.stored_horizon, gc.result.goal.status], [true, 'tomorrow', 'todo'], 'gateway: goals.create over PostgREST');
    const gc2 = await callTool(pU, 'pa.goals.create', { text: 'Gateway goal', horizon: 'tomorrow', note: 'n', idempotency_key: gk });
    eq(gc2.result.goal.id, gc.result.goal.id, 'gateway: the same idempotency_key replays the first goal');
    eq(count(`SELECT count(*) FROM public.goals WHERE user_id = ${q(U)} AND title = 'Gateway goal'`), 1, 'and creates exactly one row');
    eq((await callTool(pU, 'pa.goals.create', { text: 'Gateway goal', horizon: 'today', idempotency_key: gk })).code, 'IDEMPOTENCY_MISMATCH', 'a changed request under the same key is IDEMPOTENCY_MISMATCH (409)');
    const gid = gc.result.goal.id;
    // (the updated_at trigger would reset the date; replica mode skips it so the goal looks untouched for three days)
    db.sql(`SET session_replication_role = replica; UPDATE public.goals SET updated_at = now() - interval '3 days' WHERE id = ${q(gid)}`);
    const goalBefore = goalRow(gid);
    const gl = await callTool(pU, 'pa.goals.list', {});
    const listedGoal = gl.result.goals.find(g => g.id === gid);
    eq([gl.ok, listedGoal.stored_horizon, listedGoal.effective_horizon], [true, 'tomorrow', 'today'], 'gateway: goals.list reports the overdue tomorrow goal as effectively today');
    eq(goalRow(gid), goalBefore, 'and the stored row is byte-identical afterwards (a read-only token does not roll goals over)');
    const pr = await callTool(pU, 'pa.priorities.today', { limit: 5 });
    ok(pr.result.priorities.some(p => p.goal_id === gid && p.horizon === 'today'), 'gateway: priorities.today ranks it on its effective horizon');
    eq(goalRow(gid), goalBefore, 'and still writes nothing');
    // calendar
    const gp = await callTool(pU, 'pa.schedule.place', { goal_id: gid, date: '2026-11-13', time_start: '09:00', time_end: '10:00', timezone: 'Asia/Hong_Kong', idempotency_key: `gw-p-${tag()}` });
    eq([gp.ok, gp.result.event.time_start, gp.result.event.goal_id ?? gp.result.goal_id], [true, '09:00', gid], 'gateway: schedule.place over PostgREST');
    const sl = await callTool(pU, 'pa.schedule.list', { from: '2026-11-13', to: '2026-11-14' });
    eq(sl.result.events.map(e => [e.id, e.goal_id]), [[gp.result.event.id, gid]], 'gateway: schedule.list returns the event with its goal link');
    const gm = await callTool(pU, 'pa.schedule.move', { event_id: gp.result.event.id, if_unmodified_since: gp.result.event.updated_at, date: '2026-11-16', idempotency_key: `gw-m-${tag()}` });
    eq([gm.ok, gm.result.event.date, gm.result.event.time_start], [true, '2026-11-16', '09:00'], 'gateway: schedule.move keeps the local time (the echoed updated_at keeps its microseconds)');
    eq((await callTool(pU, 'pa.schedule.move', { event_id: gp.result.event.id, if_unmodified_since: gp.result.event.updated_at, date: '2026-11-17', idempotency_key: `gw-m-${tag()}` })).code, 'STALE_UPDATE', 'gateway: a stale event move is STALE_UPDATE');
    // goal updates and completion
    const gu = await callTool(pU, 'pa.goals.update', { goal_id: gid, if_unmodified_since: goalRow(gid).updated_at.replace(' ', 'T'), status: 'in_progress', idempotency_key: `gw-u-${tag()}` });
    eq([gu.ok, gu.result.goal.status], [true, 'in_progress'], 'gateway: goals.update with the exact updated_at string');
    eq((await callTool(pU, 'pa.goals.update', { goal_id: gid, if_unmodified_since: gc.result.goal.updated_at, text: 'x', idempotency_key: `gw-u-${tag()}` })).code, 'STALE_UPDATE', 'gateway: a stale goal update is STALE_UPDATE');
    eq((await callTool(pU, 'pa.goals.update', { goal_id: gid, if_unmodified_since: gu.result.goal.updated_at, done: true, idempotency_key: `gw-u-${tag()}` })).code, 'INVALID_INPUT', 'gateway: done is refused by the schema, not forwarded');
    const gd = await callTool(pU, 'pa.goals.complete', { goal_id: gid, done: true, if_unmodified_since: gu.result.goal.updated_at, idempotency_key: `gw-c-${tag()}` });
    eq([gd.ok, gd.result.goal.done, gd.result.synced_events], [true, true, 1], 'gateway: goals.complete over PostgREST syncs the linked event');
    ok(!(await callTool(pU, 'pa.priorities.today', {})).result.priorities.some(p => p.goal_id === gid), 'gateway: a completed goal leaves the priorities');
    const gr = await callTool(pU, 'pa.goals.complete', { goal_id: gid, done: false, if_unmodified_since: gd.result.goal.updated_at, idempotency_key: `gw-c-${tag()}` });
    eq([gr.ok, gr.result.goal.done, gr.result.goal.status], [true, false, 'in_progress'], 'gateway: reopening restores the work status');
    // isolation: V (no grants yet) is refused; with grants V still cannot see or touch U's rows
    eq((await callTool(pV, 'pa.goals.list', {})).code, 'FEATURE_NOT_GRANTED', 'gateway: a user without the grant gets FEATURE_NOT_GRANTED');
    db.sql(`INSERT INTO public.feature_grant(user_id, feature) VALUES (${q(V)}, 'life_completion') ON CONFLICT DO NOTHING`);
    const feature = await import('../app/api/lib/auth/feature-grant.js');
    feature.__resetFeatureCache();
    eq((await callTool(pV, 'pa.goals.list', { include_done: true, include_archived: true })).result.goals.some(g => g.id === gid), false, 'gateway: V does not see U\'s goals');
    eq((await callTool(pV, 'pa.goals.update', { goal_id: gid, if_unmodified_since: gr.result.goal.updated_at, text: 'hijack', idempotency_key: `gw-x-${tag()}` })).code, 'NOT_FOUND', 'gateway: V cannot update U\'s goal');
    eq((await callTool(pV, 'pa.schedule.list', { from: '2026-11-13', to: '2026-11-20' })).result.events, [], 'gateway: V does not see U\'s events');
    eq((await callTool(pU, 'pa.knowledge.search', { q: 'zzzz-no-such-term' })).result, { _notice: (await callTool(pU, 'pa.whoami', {})).result._notice, hits: [], mode: 'lexical', truncated: false }, 'gateway: lexical search over PostgREST (empty result)');
    // knowledge.save: canonical RPC, replay of the first response, genuine duplicate under a new key
    const sk = `gw-s-${tag()}`;
    const saveUrl = `https://synthetic.test/gateway/${tag()}`;
    const sv = await callTool(pU, 'pa.knowledge.save', { type: 'url', content: saveUrl, title: 'Gateway page', idempotency_key: sk });
    eq([sv.ok, sv.result.status, sv.result.title, sv.result.canonical_url], [true, 'queued', 'Gateway page', saveUrl], 'gateway: knowledge.save over PostgREST (canonical RPC, agent channel)');
    await sleep(1100);
    eq((await callTool(pU, 'pa.knowledge.save', { type: 'url', content: saveUrl, title: 'Gateway page', idempotency_key: sk })).result, sv.result, 'gateway: a retry replays the first response');
    eq((await callTool(pU, 'pa.knowledge.save', { type: 'url', content: saveUrl, title: 'Gateway page', idempotency_key: `${sk}-2` })).result.status, 'duplicate', 'gateway: the same URL under a new key is a genuine duplicate');
    eq((await callTool(pU, 'pa.knowledge.save', { type: 'url', content: 'http://localhost/admin', idempotency_key: `${sk}-3` })).code, 'INVALID_INPUT', 'gateway: an internal URL is refused');
    // quota: the per-user write window is 30 per minute; the refused call writes nothing and says when to retry
    let limited = null; const goalsBefore = count(`SELECT count(*) FROM public.goals WHERE user_id = ${q(U)}`); let made = 0;
    for (let i = 0; i < 70 && !limited; i += 1) {
      const r = await callTool(pU, 'pa.goals.create', { text: `Quota ${i}`, idempotency_key: `gw-q-${tag()}-${i}` });
      if (r.ok) made += 1; else limited = r;
    }
    ok(limited && limited.code === 'RATE_LIMITED' && limited.status === 429 && limited.retry_after_s >= 1 && limited.retry_after_s <= 60, 'gateway: the write quota is enforced with retry_after_s');
    eq(count(`SELECT count(*) FROM public.goals WHERE user_id = ${q(U)}`), goalsBefore + made, 'and the refused call created nothing');
    // audit: content-free rows, one per call, written through after() (run inline here)
    await Promise.all(pending.splice(0));
    const logged = db.json(`SELECT coalesce(jsonb_agg(DISTINCT tool), '[]') FROM public.agent_call_log WHERE user_id = ${q(U)} AND token_id = ${q(tU.id)}`);
    ok(['pa.whoami', 'pa.goals.create', 'pa.goals.list', 'pa.priorities.today', 'pa.schedule.place', 'pa.schedule.list', 'pa.schedule.move', 'pa.goals.update', 'pa.goals.complete', 'pa.knowledge.search', 'pa.knowledge.save'].every(t => logged.includes(t)), 'gateway: every tool call was audited');
    ok(count(`SELECT count(*) FROM public.agent_call_log WHERE user_id = ${q(U)} AND code = 'RATE_LIMITED' AND ok = false`) >= 1, 'including the refusal and its code');
    eq(count(`SELECT count(*) FROM public.agent_rate_bucket WHERE user_id = ${q(U)} AND tool_class IN ('read','write','search_day')`) >= 3, true, 'and the three quota classes have buckets');
  } finally { await supabase.stop(); }

  // Metered MCP path: service-only, same ownership fence and atomic replay, including after a lost response.
  const W = addUser('metered'), wToken = tokenOf(W, 'meter');
  const metered = (op, args, limit = 120, dayLimit = 2000, user = W) =>
    `SELECT public.agent_metered_call(${q(user)}, ${q(wToken.id)}, ${q(op)}, ${qj(args)}, now(), ${limit}, ${dayLimit})`;
  eq(grantsOf('agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer)'),
    { public: false, anon: false, authenticated: false, service_role: true }, 'metered RPC has no browser grants');
  fails(() => service(metered('goals', {}, 120, 2000, V)), /TOKEN_OWNER_MISMATCH/, 'metered RPC refuses a forged user');
  fails(() => service(metered('unknown', {})), /INVALID_INPUT/, 'an unregistered operation cannot run');
  const writeArgs = { p_text: 'Metered', p_key: 'm-1', p_hash: hashOf('m-1'), p_horizon: 'today', p_user: V };
  const create = metered('agent_goal_create', writeArgs, 30);
  const responses = await Promise.all([session(asService(create)), session(asService(create))]);
  ok(responses.every(r => r.code === 0), 'both concurrent metered writes returned');
  const first = JSON.parse(responses[0].out);
  eq(first.result.ok, true, 'metered goal created');
  eq(JSON.parse(responses[1].out), first, 'concurrent metered retry replays the same result');
  eq(service(create), first, 'a late same-key retry after a lost response replays the result');
  const poolSignature = 'agent_gateway_private.pool_meter(uuid,uuid,text,jsonb,timestamptz,integer,integer)';
  const poolRole = `gateway_test_${tag()}`;
  const pooled = sql => db.json(`BEGIN;
    CREATE ROLE ${poolRole} NOLOGIN NOINHERIT;
    GRANT USAGE ON SCHEMA agent_gateway_private TO ${poolRole};
    GRANT EXECUTE ON FUNCTION ${poolSignature} TO ${poolRole};
    SET LOCAL ROLE ${poolRole};
    ${sql.replace('public.agent_metered_call', 'agent_gateway_private.pool_meter')};
    ROLLBACK`);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    eq(db.sql(`SELECT has_function_privilege('${role}', '${poolSignature}', 'EXECUTE')`), 'f', `${role} cannot use pool bridge`);
  }
  fails(() => pooled('SELECT * FROM public.goals'), /permission denied/, 'pool login cannot bypass the meter to read tables');
  eq(pooled(create), first, 'pool can replay a PostgREST write with the original ID');
  fails(() => pooled(metered('goals', {}, 120, 2000, V)), /TOKEN_OWNER_MISMATCH/, 'pool enforces ownership');
  eq(service(metered('agent_goal_create', { ...writeArgs, p_hash: hashOf('other') })).result.code, 'IDEMPOTENCY_MISMATCH', 'same key with a different hash');
  const listedGoals = service(metered('goals', { limit: 20, user_id: V })).result;
  eq(listedGoals.map(g => [g.id, g.user_id]), [[first.result.goal.id, W]], 'only one owned goal materialized');
  eq(service(metered('search', { query: 'test', limit: 5 }, 120, 1)).ok, true, 'metered search succeeds');
  eq(service(metered('search', { query: 'test', limit: 5 }, 120, 1)).code, 'RATE_LIMITED', 'daily quota refused');
  eq(service(metered('search', { query: 'test', limit: 5 }, 1, 2000)).code, 'RATE_LIMITED', 'read quota takes precedence');
  eq(count(`SELECT sum(count) FROM public.agent_rate_bucket WHERE user_id = ${q(W)} AND tool_class = 'search_day'`), 2, 'read refusal skipped daily debit');
  const deniedWrite = metered('agent_goal_create', { ...writeArgs, p_key: 'denied' }, 1);
  eq(service(deniedWrite).code, 'RATE_LIMITED', 'quota precedes mutation');
  eq(count(`SELECT count(*) FROM public.agent_idempotency WHERE user_id = ${q(W)}`), 1, 'no idempotency row for a refused write');

  // ── 5. deletion fence, idempotent re-application, rollback ────────────────────────────────────────────────────────────
  // A user with rows in all three tables: every p_user RPC is refused once the deletion record exists (the hold), and writes
  // that were in flight cannot start after it. (The full erase flow is covered in test-account-erase-db.mjs.)
  const Z = addUser('z'), tZ = tokenOf(Z, 'Z-1');
  observe(Z, tZ.id, 'pa.goals.list', true);
  take(Z, tZ.id, 'read', minute(), 100);
  const zGoal = goalCreate(Z, tZ.id, 'z-1', { text: 'Z goal' });
  eq([count(`SELECT count(*) FROM public.agent_call_log WHERE user_id = ${q(Z)}`), count(`SELECT count(*) FROM public.agent_rate_bucket WHERE user_id = ${q(Z)}`), count(`SELECT count(*) FROM public.agent_idempotency WHERE user_id = ${q(Z)}`)], [1, 1, 1], 'Z has a row in each of the three tables');
  db.sql(`INSERT INTO public.user_deletion(user_id, requested_by, step, brain_state) VALUES (${q(Z)}, ${q(Z)}, 'fenced', 'never_enrolled')`);
  const guarded = [
    ['agent_call_observe', `SELECT public.agent_call_observe(${q(Z)}, ${q(tZ.id)}, 'pa.late', true, NULL, 1)`],
    ['agent_metered_call', `SELECT public.agent_metered_call(${q(Z)}, ${q(tZ.id)}, 'goals', '{}', now(), 120, 2000)`],
    ['agent_rate_take', `SELECT public.agent_rate_take(${q(Z)}, ${q(tZ.id)}, 'read', date_trunc('minute', now()), 100)`],
    ['agent_goal_create', goalCreateSql(Z, tZ.id, 'z-late', hashOf('z'), { text: 'too late' })],
    ['agent_goal_update', `SELECT public.agent_goal_update(${q(Z)}, ${q(tZ.id)}, 'z-late', ${q(hashOf('z'))}, ${q(zGoal.goal.id)}, now(), '{"text":"x"}')`],
    ['agent_goal_complete', `SELECT public.agent_goal_complete(${q(Z)}, ${q(tZ.id)}, 'z-late', ${q(hashOf('z'))}, ${q(zGoal.goal.id)}, true, now())`],
    ['agent_goal_place', `SELECT public.agent_goal_place(${q(Z)}, ${q(tZ.id)}, 'z-late', ${q(hashOf('z'))}, ${q(zGoal.goal.id)}, '2026-11-01', NULL, NULL, NULL, true)`],
    ['agent_event_move', `SELECT public.agent_event_move(${q(Z)}, ${q(tZ.id)}, 'z-late', ${q(hashOf('z'))}, ${q(randomUUID())}, now(), '{"date":"2026-11-01"}')`],
    ['agent_capture', `SELECT public.agent_capture(${q(Z)}, ${q(tZ.id)}, 'z-late', ${q(hashOf('z'))}, '{}', '{}')`]];
  for (const [name, sql] of guarded) fails(() => service(sql), /ACCOUNT_DELETION_PENDING/, `${name}: refused for an account being erased`);
  fails(() => pooled(guarded.find(([name]) => name === 'agent_metered_call')[1]), /ACCOUNT_DELETION_PENDING/, 'pool enforces deletion hold');
  eq(resolve(tZ.token), { ok: false, code: 'NOT_FOUND' }, 'and the gateway cannot even resolve its tokens (no new call enters)');
  eq([count(`SELECT count(*) FROM public.agent_call_log WHERE user_id = ${q(Z)}`), count(`SELECT count(*) FROM public.agent_idempotency WHERE user_id = ${q(Z)}`), count(`SELECT count(*) FROM public.goals WHERE user_id = ${q(Z)} AND title = 'too late'`)], [1, 1, 0], 'no late write landed');
  db.sql(`DELETE FROM public.user_deletion WHERE user_id = ${q(Z)}`);

  // Applying the migration again changes nothing (wrapper pairs are left alone) and keeps everything working.
  const shape = () => db.sql(`SELECT (SELECT count(*) FROM account_erase_private.wrapped) || '/' || (SELECT count(*) FROM account_erase_private.plan) || '/' ||
    (SELECT count(*) FROM pg_proc WHERE proname LIKE 'agent\\_%' OR proname IN ('issue_api_token', 'resolve_api_token')) || '/' || (SELECT count(*) FROM pg_policies WHERE tablename LIKE 'agent\\_%')`);
  const before = shape();
  const zoneDefs = () => db.sql(`SELECT pg_get_functiondef('account_erase_inner.knowledge_capture(uuid,jsonb,text)'::regprocedure)
    || pg_get_functiondef('agent_gateway_private.tz_valid(text)'::regprocedure)`);
  const optimized = zoneDefs();
  db.sql(undoTimezone);
  db.sql(undoTimezone);
  ok(zoneDefs() !== optimized, 'timezone rollback restores the catalog checks');
  db.sql(migration);
  db.sql(meteredSQL);
  db.sql(timezoneSQL);
  db.sql(timezoneSQL);
  eq(zoneDefs(), optimized, 'reapplying timezone migration restores both definitions exactly');
  eq(shape(), before, 'a second application changes nothing');
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE NOT account_erase_private.wrapped_pair_ok(w.public_fn)`), '0', 'every wrapper pair still validates');
  eq(goalCreate(U, tU.id, 'after-reapply', { text: 'Still works' }).ok, true, 'and the RPCs answer');
  eq(grantsOf('issue_api_token(text,text,text[],integer)'), { public: false, anon: false, authenticated: true, service_role: false }, 'grants unchanged after re-application');

  // Rollback: gateway objects gone, the previous signature and behaviour are back, no agent token survives.
  db.sql(readFileSync(new URL('../../../supabase/rollbacks/20261215033500_agent_pool_meter.sql', import.meta.url), 'utf8'));
  db.sql(undoTimezone);
  db.sql(undoMetered);
  db.sql(undoMetered);
  db.sql(rollback);
  eq(count(`SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'agent\\_%'`), 0, 'rollback removes every agent_ function');
  eq(db.sql(`SELECT to_regclass('public.agent_call_log') IS NULL AND to_regclass('public.agent_idempotency') IS NULL AND to_regclass('public.agent_rate_bucket') IS NULL AND to_regnamespace('agent_gateway_private') IS NULL`), 't', 'and the tables and the helper schema');
  eq(count(`SELECT count(*) FROM account_erase_private.plan WHERE relation::text LIKE '%agent\\_%'`) + count(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn::text LIKE '%agent\\_%'`), 0, 'and the erase-plan and wrapper records');
  eq(db.sql(`SELECT to_regprocedure('public.issue_api_token(text,text)') IS NOT NULL AND to_regprocedure('public.issue_api_token(text,text,text[],integer)') IS NULL`), 't', 'the two-parameter issue_api_token is back and is the only overload');
  eq(db.sql(`SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'api_tokens' AND column_name = 'expires_at'`), '0', 'expires_at is gone');
  eq(count(`SELECT count(*) FROM public.api_tokens WHERE kind = 'agent'`), 0, 'agent tokens are removed with the feature');
  fails(() => db.sql(insertToken('agent', arr(['life:read']), 'now()')), /api_tokens_kind_check|expires_at/, 'the kind check no longer admits agent');
  eq(asUser(A, `SELECT public.issue_api_token('clipper', 'after rollback')`).ok, true, 'clipper issuance works through the restored two-parameter function');
  const resolvedAfter = resolve(clip.token);
  eq(Object.keys(resolvedAfter).sort(), ['id', 'kind', 'ok', 'user_id'], 'resolve_api_token answers with the old shape');
  db.sql(rollback);
  db.sql(migration);
  eq(issue(A, 'agent', 'after re-apply', ['life:read'], 3600).ok, true, 'the migration applies again after a rollback (and the rollback is re-runnable)');
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE NOT account_erase_private.wrapped_pair_ok(w.public_fn)`), '0', 'wrapper pairs validate after re-application');

  console.log(`PASS: agent gateway G-a + G-b ${passed} checks — gateway end to end over PostgREST (tools, rollover without writes, quota, audit), credentials (kind, scopes CHECK, expiry, limit, resolve, revoke, non-agent kinds unchanged), grants for every new signature, RLS and column grants, owner mismatch, idempotency (replay, mismatch, no residue, 7-day window, concurrency), capture, goals, completion, placement, moves (DST), rate buckets, call log, JS parity, deletion fence, idempotent apply and rollback`);
} finally {
  db.drop();
}
