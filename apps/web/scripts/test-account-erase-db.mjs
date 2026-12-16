#!/usr/bin/env node
// P6-a account deletion, PostgreSQL gates (plan docs/superpowers/plans/2026-10-10-second-user-p6a.md §6).
//   node apps/web/scripts/test-account-erase-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (the trust-boundary
// harness), plus the real PostgREST binary for the HTTP 410 check. No application credentials or network.
// Users: A owner/admin; B (seedUsers, has Brain) → refused at BRAIN_ERASE_REQUIRED; C (PA only) → erased
// completely; D (privileged mechanism fixture with a full immutable Brain chain); E (granted then revoked
// brain_machine) → refused; F (plain non-admin, the oracle probe); W (owns a workspace) → refused.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT } from './trust-boundary/lib/pg.mjs';
import { seedUsers, makeUser, seedGenericFor } from './trust-boundary/lib/fixtures.mjs';
import { startLocalSupabase } from './trust-boundary/lib/supabase-local.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261012100000_account_deletion.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261012100000_account_deletion.sql', import.meta.url), 'utf8');
// Later migrations that patch objects this one (re)creates (plan, account_erase_step): re-applied in chain order after
// every re-application of the base migration so the harness keeps testing the current chain.
const LATER = ['20261022140000_brain_reading_tenancy.sql', '20261022150000_brain_erase_channel.sql', '20261023130000_agent_gateway.sql', '20261214170000_agent_metered_call.sql'];
const laterMigrations = LATER.map(f => readFileSync(new URL(`../../../supabase/migrations/${f}`, import.meta.url), 'utf8'));
const laterRollbacks = LATER.map(f => readFileSync(new URL(`../../../supabase/rollbacks/${f}`, import.meta.url), 'utf8')).reverse();
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };

const db = await createDatabase(repoRoot);
const service = statement => db.asUserJson(null, 'service_role', statement);
const asUser = (u, statement) => db.asUserJson(u.id, 'authenticated', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const count = sql => Number(db.sql(sql));
const planRows = () => db.json(`SELECT jsonb_agg(jsonb_build_object('rel', relation::text, 'pred', predicate) ORDER BY ord) FROM account_erase_private.plan`);
/** Rows per plan relation owned by `id` (predicate $1 = id). */
function ownedCounts(id) {
  const out = {};
  for (const r of planRows()) out[r.rel] = count(`SELECT count(*) FROM ${r.rel} WHERE ${r.pred.replaceAll('$1', `${q(id)}::uuid`)}`);
  return out;
}
const step = (u, name) => service(`SELECT public.account_erase_step(${q(u.id)}, ${q(name)})`);
const status = u => service(`SELECT public.account_erase_status(${q(u.id)})`);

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
const claims = (u, role = 'authenticated') => `SELECT set_config('request.jwt.claims', ${q(JSON.stringify(u ? { sub: u.id, role } : { role }))}, false);`;

function newUser(tag, { admin = false } = {}) {
  const u = makeUser(tag);
  db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(u.id)},${q(u.email)});
    ${admin ? `UPDATE public.profiles SET role='admin' WHERE id=${q(u.id)};` : ''}
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(u.id)},1) ON CONFLICT DO NOTHING;`);
  return u;
}
/** One article through the real legacy import (saved_urls → content_item → current revision: the deferred FK cycle). */
function importArticle(u) {
  const saved = randomUUID();
  db.sql(`INSERT INTO public.saved_urls(id,user_id,url,title,content) VALUES (${q(saved)},${q(u.id)},${q(u.url)},${q(u.title)},${q(u.body)})`);
  const fingerprint = db.sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM public.saved_urls s WHERE id=${q(saved)}`);
  const result = service(`SELECT public.knowledge_legacy_import_apply(${q(u.id)},${q(saved)},${q(fingerprint)},${q(u.url)},1)`);
  assert.ok(result?.ok, `import for ${u.tag}: ${JSON.stringify(result)}`);
  u.saved = saved;
  u.item = db.sql(`SELECT id FROM public.content_item WHERE saved_url_id=${q(saved)} AND user_id=${q(u.id)}`);
  u.revision = db.sql(`SELECT current_revision_id FROM public.content_item WHERE id=${q(u.item)}`);
}
const BRAIN_TABLE = name => /^(brain_machine_private|brain_reading_private|pa_lh_private)\./.test(name)
  || /^public\.(pa_bridge_|pa_source_|pa_brain_)/.test(name);

try {
  // ── setup ─────────────────────────────────────────────────────────────────────────────────────
  const { A, B } = seedUsers(db);
  db.sql(`UPDATE account_erase_private.settings SET drain_floor = interval '0'`);
  // seedUsers gives every user a workspace; B's is a fixture artifact here (W covers workspaces).
  db.sql(`UPDATE public.content_item SET workspace_id = NULL WHERE user_id=${q(B.id)}; UPDATE public.grain SET workspace_id = NULL WHERE user_id=${q(B.id)};
    DELETE FROM public.workspace_member WHERE workspace_id=${q(B.workspace)}; DELETE FROM public.workspace WHERE id=${q(B.workspace)};`);

  // ── 0. structure: idempotent migration, registries, coverage gates ────────────────────────────
  const before = db.sql(`SELECT count(*) || '/' || (SELECT count(*) FROM account_erase_private.plan) || '/' || (SELECT count(*) FROM pg_policies WHERE policyname='account_deletion_fence') FROM account_erase_private.wrapped`);
  db.sql(migration);
  // The deletion migration rebuilds the plan (DELETE + INSERT); later migrations that edit plan rows re-assert them.
  for (const later of laterMigrations) db.sql(later);
  eq(db.sql(`SELECT count(*) || '/' || (SELECT count(*) FROM account_erase_private.plan) || '/' || (SELECT count(*) FROM pg_policies WHERE policyname='account_deletion_fence') FROM account_erase_private.wrapped`), before, 'second application changes nothing');
  eq(count(`SELECT count(*) FROM account_erase_private.wrapped w WHERE NOT account_erase_private.wrapped_pair_ok(w.public_fn)`), 0, 'every wrapper pair validates');

  // Completeness: the transitive ownership closure (ownership column / auth.users FK, then anything with an
  // FK to an owned table) is entirely in the plan or the reviewed exclusions.
  const unclassified = db.json(`WITH RECURSIVE app AS (
      SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema','supabase_migrations','auth','account_erase_private','account_erase_inner') AND n.nspname NOT LIKE 'pg\\_%'),
    owned(oid) AS (
      SELECT a.oid FROM app a WHERE EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid=a.oid AND x.attname IN ('user_id','owner_id','actor') AND NOT x.attisdropped)
         OR EXISTS (SELECT 1 FROM pg_constraint f WHERE f.conrelid=a.oid AND f.contype='f' AND f.confrelid='auth.users'::regclass)
      UNION SELECT f.conrelid FROM pg_constraint f JOIN owned o ON o.oid=f.confrelid WHERE f.contype='f' AND f.conrelid IN (SELECT oid FROM app) AND f.conrelid<>f.confrelid)
    SELECT coalesce(jsonb_agg(oid::regclass::text), '[]') FROM owned
     WHERE oid NOT IN (SELECT relation FROM account_erase_private.plan) AND oid NOT IN (SELECT relation FROM account_erase_private.exclusion)`);
  eq(unclassified, [], 'every owned table (transitive) is in the deletion plan or excluded with a reason');
  // The plan order is a valid child-first order once self-references and deferred edges are ignored.
  const orderViolations = db.json(`SELECT coalesce(jsonb_agg(f.conrelid::regclass::text || ' -> ' || f.confrelid::regclass::text), '[]')
    FROM pg_constraint f JOIN account_erase_private.plan c ON c.relation=f.conrelid JOIN account_erase_private.plan p ON p.relation=f.confrelid
    WHERE f.contype='f' AND f.conrelid<>f.confrelid AND NOT (f.condeferrable AND f.condeferred) AND c.ord >= p.ord`);
  eq(orderViolations, [], 'children are deleted before their parents (non-deferred, cross-table edges)');
  // Fence coverage: every authenticated-writable table has RLS and the RESTRICTIVE fence policy.
  eq(db.json(`SELECT coalesce(jsonb_agg(c.oid::regclass::text), '[]') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema','auth','storage','supabase_migrations')
      AND (has_table_privilege('authenticated',c.oid,'INSERT') OR has_table_privilege('authenticated',c.oid,'UPDATE') OR has_table_privilege('authenticated',c.oid,'DELETE'))
      AND (NOT c.relrowsecurity OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='account_deletion_fence' AND NOT p.polpermissive))`), [],
    'every authenticated-writable table carries the RESTRICTIVE account_deletion_fence');
  // Service-path coverage: every service-executable public function with a user argument is wrapped or excepted.
  eq(db.json(`SELECT coalesce(jsonb_agg(p.oid::regprocedure::text), '[]') FROM pg_proc p
    WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' AND has_function_privilege('service_role',p.oid,'EXECUTE')
      AND EXISTS (SELECT 1 FROM generate_subscripts(p.proargtypes::oid[],1) k WHERE p.proargnames[k+1] IN ('p_user','p_actor','p_user_id','p_owner') AND (p.proargtypes::oid[])[k]='uuid'::regtype)
      AND NOT EXISTS (SELECT 1 FROM account_erase_private.wrapped w WHERE w.public_fn=p.oid AND account_erase_private.wrapped_pair_ok(w.public_fn))
      AND NOT EXISTS (SELECT 1 FROM account_erase_private.service_exception e WHERE e.fn=p.oid)`), [],
    'every user-taking service function holds the deletion lock or is a reviewed exception');
  // Workers: claims and enqueues check user_deletion; completions are wrappers.
  eq(db.json(`SELECT coalesce(jsonb_agg(p.proname), '[]') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND (p.proname LIKE '%\\_jobs\\_claim' OR p.proname LIKE '%\\_enqueue') AND strpos(p.prosrc, 'user_deletion') = 0`), [], 'claims and enqueues skip users being erased');
  eq(db.json(`SELECT coalesce(jsonb_agg(p.proname), '[]') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE '%\\_job\\_complete'
    AND NOT EXISTS (SELECT 1 FROM account_erase_private.wrapped w WHERE w.public_fn=p.oid)`), [], 'every job completion is a hold wrapper');
  // Credential tables: the begin fence handles each one; a new credential-like table must be classified.
  const CREDENTIAL_TABLES = ['public.api_tokens', 'public.service_principal', 'public.feature_grant', 'public.channel_binding', 'public.channel_link_nonce',
    'public.channel_identities', 'pa_materializer_private.device_grant', 'brain_machine_private.jev_grant', 'public.pa_bridge_grant',
    'public.knowledge_identity_alias', 'public.review_sessions', 'public.principal_observation',
    // user_invite (20261020120000) holds no secret (the link token lives in GoTrue); resend and revoke hold the
    // invited account, and its rows go with the auth.users delete (reviewed exclusion).
    'public.user_invite'];
  eq(db.json(`SELECT coalesce(jsonb_agg(n.nspname || '.' || c.relname ORDER BY 1), '[]') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema','auth') AND c.relname ~ '(grant|token|device|credential|secret|session|binding|identit|nonce|principal|invite)'
      AND NOT ((n.nspname || '.' || c.relname) = ANY (${q(`{${CREDENTIAL_TABLES.join(',')}}`)}::text[]))`), [], 'credential-like tables are all classified');
  ok(!JSON.parse(db.sql(`SELECT to_jsonb(has_function_privilege('anon','account_erase_private.permits(uuid)','EXECUTE') OR has_function_privilege('authenticated','account_erase_private.permits(uuid)','EXECUTE') OR has_function_privilege('service_role','account_erase_private.permits(uuid)','EXECUTE'))`)),
    'the deletion-channel predicate is not executable by any API role');
  ok(db.sql(`SELECT nspname FROM pg_namespace WHERE oid='account_erase_inner'::regnamespace`) !== 'public', 'inner functions live outside the exposed schema');

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────
  const C = newUser('charlie'), E = newUser('echo'), F = newUser('foxtrot'), W = newUser('whiskey'), D = newUser('delta');
  const PA_FEATURES = ['knowledge_reader', 'knowledge_capture', 'semantic_search'];
  for (const feature of PA_FEATURES) eq(asUser(A, `SELECT public.admin_grant_feature(${q(C.id)}, ${q(feature)}) -> 'ok'`), true, `A grants ${feature} to C`);
  eq(asUser(A, `SELECT public.admin_set_spend_limit(${q(C.id)}, 'llm_text', 'day', 2000000) -> 'ok'`), true, 'A sets C a limit');
  eq(asUser(A, `SELECT public.admin_set_spend_limit(${q(C.id)}, 'embedding', 'day', 1000000) -> 'ok'`), true, 'A sets C an embedding limit');
  const multiHash = sha256(`multi-${C.nonce}`), soloHash = sha256(`solo-${C.nonce}`);
  eq(asUser(A, `SELECT public.admin_register_service_principal('scheduler', ${q(multiHash)}, ${qj({ users: [A.id, C.id] })}, 'multi') -> 'ok'`), true, 'multi-tenant principal with A and C');
  eq(asUser(A, `SELECT public.admin_register_service_principal('scheduler', ${q(soloHash)}, ${qj({ users: [C.id] })}, 'solo') -> 'ok'`), true, 'single-tenant principal for C');
  db.sql(`INSERT INTO public.channel_identities(user_id,channel,external_id) VALUES (${q(C.id)},'telegram',${q(C.channelId)})`);
  eq(asUser(A, `SELECT public.admin_bind_channel(${q(C.id)}, 'telegram', ${q(`tg${C.nonce}`)}) -> 'ok'`), true, 'A binds C (audit row with external id)');
  importArticle(C);
  db.sql(`INSERT INTO public.api_tokens(user_id,name,token_hash,kind,label) VALUES (${q(C.id)},'clipper',${q(sha256(C.token))},'clipper','c');
    INSERT INTO pa_materializer_private.device_grant(token_hash,user_id,device_id,capture_epoch,not_before,expires_at)
      VALUES (${q(sha256(`device-${C.tag}`))},${q(C.id)},${q(C.device)},1,now()-interval '1 hour',now()+interval '30 days');
    INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES (${q(C.id)},${q(C.item)},${q(C.revision)},1,'claim',${q(`${C.tag} grain`)});
    INSERT INTO public.goals(id,user_id,title) VALUES (${q(C.goal)},${q(C.id)},${q(C.goalTitle)});
    INSERT INTO public.goals(user_id,title,parent_goal_id) VALUES (${q(C.id)},'child goal',${q(C.goal)});
    INSERT INTO public.app_state(user_id,key,value) VALUES (${q(C.id)},'project-priority-v2',${qj({ m: C.stateMarker })});
    INSERT INTO auth.sessions(user_id) VALUES (${q(C.id)});
    INSERT INTO auth.refresh_tokens(token,user_id,revoked) VALUES ('rt-${C.nonce}', ${q(C.id)}, false);`);
  // Agent gateway (20261023130000): C has a live agent token with a call-log row, a rate bucket and an idempotency row, so all
  // three new tables are exercised by the erase (the generic synthesizer cannot satisfy their composite owner FK).
  const cAgentToken = randomUUID();
  db.sql(`INSERT INTO public.api_tokens(id,user_id,name,token_hash,kind,label,scopes,expires_at)
    VALUES (${q(cAgentToken)},${q(C.id)},'agent',${q(sha256(`agent-${C.nonce}`))},'agent','c-agent','{life:write}',now()+interval '1 day')`);
  eq(service(`SELECT public.agent_call_observe(${q(C.id)}, ${q(cAgentToken)}, 'pa.goals.list', true, NULL, 5) -> 'ok'`), true, 'C has an agent call-log row');
  eq(service(`SELECT public.agent_rate_take(${q(C.id)}, ${q(cAgentToken)}, 'read', date_trunc('minute', now()), 100) -> 'ok'`), true, 'C has a rate bucket');
  eq(service(`SELECT public.agent_goal_create(${q(C.id)}, ${q(cAgentToken)}, 'erase-1', ${q(sha256('erase'))}, 'agent goal', 'inbox', NULL, NULL, NULL, NULL, NULL, NULL) -> 'ok'`), true, 'C has an idempotency row');
  eq(['agent_call_log', 'agent_idempotency', 'agent_rate_bucket'].map(t => count(`SELECT count(*) FROM public.${t} WHERE user_id=${q(C.id)}`)), [1, 1, 1], 'one row in each of the three agent tables');
  // The same personal rows seedUsers gives A and B (no workspace, no Brain), plus rows the generic
  // synthesizer cannot build because of CHECK rules or validating triggers.
  db.sql(`INSERT INTO public.tasks(id,user_id,title) VALUES (${q(C.task)},${q(C.id)},${q(C.taskTitle)});
    INSERT INTO public.calendar_events(id,user_id,title,date) VALUES (${q(C.event)},${q(C.id)},${q(C.eventTitle)},current_date);
    INSERT INTO public.journal_entries(user_id,entry_date,narrative) VALUES (${q(C.id)},current_date,${q(C.journal)});
    INSERT INTO public.user_settings(user_id,key,value) VALUES (${q(C.id)},'timezone',${qj({ m: C.settingMarker })});
    INSERT INTO public.app_state_operation_receipts(user_id,key,operation_id,request,outcome) VALUES (${q(C.id)},'project-priority-v2',${q(randomUUID())},'{}','state_conflict');
    INSERT INTO public.knowledge_legacy_cutover_receipt(user_id,subject,subject_id,action,deleted_row) VALUES (${q(C.id)},'saved_urls',${q(C.saved)},'delete_duplicate_save','{}');
    INSERT INTO public.knowledge_rule_score(user_id,revision_id,applicability,details,engine_version,engine_hash,config_hash,normalization_version)
      VALUES (${q(C.id)},${q(C.revision)},'not_applicable','{}','e','h','c','n');
    INSERT INTO public.knowledge_source_policy(user_id,source,enabled,ocr_allowed,provider,monthly_cap_fen) VALUES (${q(C.id)},'wechat',true,true,'test',100);
    INSERT INTO llm_private.usage(call_id,attempt,task,config_version,provider_id,model,ok,price_version,latency_ms,user_id)
      VALUES (${q(randomUUID())},1,'title',1,'pp','m',true,1,5,${q(C.id)});
    INSERT INTO llm_private.test_reservation(actor) VALUES (${q(C.id)});
    INSERT INTO public.life_completion_commands(user_id,event_uuid,source,source_id,request,request_hash,result)
      VALUES (${q(C.id)},${q(randomUUID())},'goal',${q(C.goal)},'{}',${q(sha256(`lc-${C.nonce}`))},'{}');
    INSERT INTO public.channel_link_nonce(nonce_hash,user_id,channel,expires_at) VALUES (${q(sha256(`nonce-${C.nonce}`))},${q(C.id)},'telegram',now()+interval '5 minutes');`);
  eq(service(`SELECT public.knowledge_source_budget_reserve(${q(C.id)}, ${q(randomUUID())}, 'wechat', 'test', 'ocr', 10) -> 'state'`), 'reserved', 'a real budget reservation for C (reservation + month rows)');
  // Leased work for C: an extraction job and a grain job.
  db.sql(`INSERT INTO public.knowledge_job(id,user_id,item_id,kind,dedupe_key,payload,state,lease_token,lease_until,attempts)
      VALUES (${q(C.job)},${q(C.id)},${q(C.item)},'extract','extract:${C.nonce}',${qj({ capture_epoch: 1 })},'leased',${q(C.request)},now()+interval '5 minutes',1);
    INSERT INTO public.knowledge_grain_job(user_id,item_id,revision_id,state,lease_token,lease_until,attempts)
      VALUES (${q(C.id)},${q(C.item)},${q(C.revision)},'leased',${q(randomUUID())},now()+interval '5 minutes',1)
      ON CONFLICT (user_id,item_id) DO UPDATE SET state='leased', lease_token=excluded.lease_token, lease_until=excluded.lease_until;`);
  const skippedC = seedGenericFor(db, [C], { skip: name => BRAIN_TABLE(name) || /^public\.workspace/.test(name) });
  // Activated fences for C (legacy capture and app_state), so both policy guards are exercised by the erase.
  // Activation requires a reconciled queue: the synthetic queue row points at C's canonical article.
  db.sql(`UPDATE public.articles_queue SET status='waiting_for_body', canonical_item_id=${q(C.item)}, canonical_row_version=1, available_after=now() WHERE user_id=${q(C.id)}`);
  db.sql(`INSERT INTO public.knowledge_legacy_write_policies(user_id,activated_capture_epoch) VALUES (${q(C.id)},1);
    INSERT INTO public.app_state_write_policies(user_id,key) VALUES (${q(C.id)},'project-priority-v2') ON CONFLICT DO NOTHING;`);
  if (process.env.P6A_DEBUG) console.log(JSON.stringify(skippedC, null, 1));
  // Every non-Brain plan relation has a row for C, except reviewed state tables written only through their RPCs.
  // Reviewed: rows here exist only through an RPC's own state machine, only inside one transaction, or are
  // refused by begin; their deletion is the same plain "<owner> = $1" statement as every other relation.
  const ALLOWED_EMPTY_C = new Set([
    'public.knowledge_read_policy', 'public.knowledge_read_policy_event',          // read-policy RPC state machine
    'public.knowledge_collection_event',                                           // validated against a manual capture receipt
    'knowledge_fence_private.write_context', 'app_state_fence_private.write_context', // permits live inside one transaction
    'public.workspace', 'public.workspace_member']);                               // begin refuses workspace relationships
  const cBefore = ownedCounts(C.id);
  const missingC = Object.entries(cBefore).filter(([rel, n]) => n === 0 && !BRAIN_TABLE(rel.includes('.') ? rel : `public.${rel}`) && !ALLOWED_EMPTY_C.has(rel) && !ALLOWED_EMPTY_C.has(`public.${rel}`));
  eq(missingC.map(([rel]) => rel), [], `C has a row in every non-Brain plan relation (generic skips: ${JSON.stringify(Object.keys(skippedC))})`);

  // ── 1. the narrow channel (D: privileged full Brain chain) ────────────────────────────────────
  importArticle(D);
  const dJob = randomUUID(), dEvent = randomUUID(), dGrant = randomUUID(), v1 = randomUUID(), v2 = randomUUID();
  db.sql(`INSERT INTO brain_machine_private.job(id,user_id,saved_id,pins,model,recipe,authorized_at,expires_at,state)
      VALUES (${q(dJob)},${q(D.id)},${q(D.saved)},${qj({ saved_id: D.saved, item_id: D.item, revision_id: D.revision, capture_epoch: 1, workspace_id: null })},'deepseek-flash','pa-brain-machine/1',now(),now()+interval '1 day','pending');
    INSERT INTO brain_machine_private.claim(user_id,request_id,job_id) VALUES (${q(D.id)},${q(randomUUID())},${q(dJob)});
    INSERT INTO brain_machine_private.authorization_request(user_id,request_id,job_id,input) VALUES (${q(D.id)},${q(randomUUID())},${q(dJob)},'{}');
    INSERT INTO brain_machine_private.execution(job_id,execution_id) VALUES (${q(dJob)},${q(randomUUID())});
    INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES (${q(dJob)},'{}',${q(sha256('d-result'))});
    INSERT INTO brain_machine_private.feedback(event_id,user_id,job_id,revision,value) VALUES (${q(dEvent)},${q(D.id)},${q(dJob)},1,'useful');
    INSERT INTO brain_machine_private.feedback_receipt(event_id,receipt_id) VALUES (${q(dEvent)},${q(randomUUID())});
    INSERT INTO brain_machine_private.jev_grant(id,user_id,job_id,pins,expires_at) VALUES (${q(dGrant)},${q(D.id)},${q(dJob)},'{}',now()+interval '1 day');
    INSERT INTO brain_machine_private.jev_revocation(grant_id) VALUES (${q(dGrant)});
    INSERT INTO public.pa_source_version(version_id,user_id,content_item_id,source_id,extraction_status) VALUES (${q(v1)},${q(D.id)},${q(D.item)},${q(D.saved)},'content_unavailable');
    INSERT INTO public.pa_source_version(version_id,user_id,content_item_id,source_id,extraction_status,supersedes_version_id) VALUES (${q(v2)},${q(D.id)},${q(D.item)},${q(D.saved)},'content_unavailable',${q(v1)});
    INSERT INTO public.pa_source_link(user_id,saved_url_id,content_item_id,version_id) VALUES (${q(D.id)},${q(D.saved)},${q(D.item)},${q(v2)});
    INSERT INTO public.pa_bridge_outbox(user_id,event_id,scope_key,producer_sequence,request_body,envelope) VALUES (${q(D.id)},${q(randomUUID())},'d-scope',1,'{}','{}');
    INSERT INTO public.pa_bridge_rejection(user_id,event_id,request_body,error_code) VALUES (${q(D.id)},${q(randomUUID())},'{}','X');`);
  // Negative: no user_deletion row, GUC names A → A's immutable rows stay (authorization_request is immutable).
  db.sql(`INSERT INTO brain_machine_private.authorization_request(user_id,request_id,job_id,input) VALUES (${q(A.id)},${q(randomUUID())},${q(A.job)},'{}')`);
  const aImmutable = `DELETE FROM brain_machine_private.authorization_request WHERE user_id=${q(A.id)}`;
  fails(() => db.sql(`SELECT set_config('pa.erasure_user', ${q(A.id)}, false); ${aImmutable}`), /BRAIN_IMMUTABLE/, 'GUC=A without a deletion record deletes nothing');
  db.sql(`INSERT INTO public.user_deletion(user_id,requested_by,step,brain_state) VALUES (${q(D.id)},${q(A.id)},'fenced','never_enrolled')`);
  fails(() => db.sql(`SELECT set_config('pa.erasure_user', ${q(D.id)}, false); DELETE FROM brain_machine_private.result WHERE job_id=${q(dJob)}`), /BRAIN_IMMUTABLE/, 'GUC=D while D is only fenced deletes nothing');
  db.sql(`UPDATE public.user_deletion SET step='brain_cleared' WHERE user_id=${q(D.id)}`);
  fails(() => db.sql(`SELECT set_config('pa.erasure_user', ${q(D.id)}, false); ${aImmutable}`), /BRAIN_IMMUTABLE/, 'GUC=D cannot delete A\'s rows');
  fails(() => db.asUser(D.id, 'authenticated', `SELECT set_config('pa.erasure_user', ${q(D.id)}, false); DELETE FROM brain_machine_private.result WHERE job_id=${q(dJob)}`), /permission denied/, 'an API role cannot use the channel');
  const aBrainBefore = count(`SELECT count(*) FROM brain_machine_private.authorization_request WHERE user_id=${q(A.id)}`);
  const dResult = step(D, 'pa_erased');
  eq(dResult.ok, true, `privileged pa_erased for D succeeds: ${JSON.stringify(dResult)}`);
  for (const [rel, where] of [['brain_machine_private.job', `user_id=${q(D.id)}`], ['brain_machine_private.result', `job_id=${q(dJob)}`],
    ['brain_machine_private.feedback_receipt', `event_id=${q(dEvent)}`], ['brain_machine_private.jev_revocation', `grant_id=${q(dGrant)}`],
    ['public.pa_source_version', `user_id=${q(D.id)}`], ['public.pa_bridge_outbox', `user_id=${q(D.id)}`]]) {
    eq(count(`SELECT count(*) FROM ${rel} WHERE ${where}`), 0, `D's ${rel} rows are erased through the channel`);
  }
  eq(count(`SELECT count(*) FROM brain_machine_private.authorization_request WHERE user_id=${q(A.id)}`), aBrainBefore, 'A\'s Brain rows are untouched');

  // ── 2. owner protection, workspace, admin-only ────────────────────────────────────────────────
  eq(asUser(A, `SELECT public.account_erase_begin(${q(A.id)}) -> 'code'`), 'ACCOUNT_ERASE_SELF_FORBIDDEN', 'an admin cannot erase themselves');
  const A2 = newUser('alpha2', { admin: true });
  eq(asUser(A, `SELECT public.account_erase_begin(${q(A2.id)}) -> 'code'`), 'ACCOUNT_ERASE_OWNER_FORBIDDEN', 'an admin account cannot be erased');
  fails(() => asUser(F, `SELECT public.account_erase_begin(${q(C.id)})`), /ACCESS_ADMIN_REQUIRED/, 'a non-admin cannot begin');
  db.sql(`INSERT INTO public.workspace(id,owner_id,name) VALUES (${q(W.workspace)},${q(W.id)},'w');
    INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(W.workspace)},${q(A.id)},'reader');`);
  eq(asUser(A, `SELECT public.account_erase_begin(${q(W.id)}) -> 'code'`), 'ACCOUNT_ERASE_WORKSPACE_UNSUPPORTED', 'workspace relationships are refused');
  eq(count(`SELECT count(*) FROM public.workspace_member WHERE user_id=${q(A.id)} AND workspace_id=${q(W.workspace)}`), 1, 'A\'s membership is unchanged');

  // ── 3. credential races (two connections, lock held then paused) ───────────────────────────────
  const issueThenPause = await Promise.all([
    session(`${claims(C)} SET ROLE authenticated; BEGIN; SELECT public.issue_api_token('clipper','race') ->> 'ok'; SELECT pg_sleep(1.5); COMMIT;`),
    new Promise(r => setTimeout(r, 300)).then(() => session(`${claims(A)} SET ROLE authenticated; SELECT public.account_erase_begin(${q(C.id)}) ->> 'ok';`)),
  ]);
  ok(issueThenPause[0].code === 0 && issueThenPause[1].code === 0 && issueThenPause[1].out.endsWith('true'), `issuer and begin both finish without deadlock: ${issueThenPause.map(s => s.out + ' ' + s.err).join(' | ')}`);
  ok(issueThenPause[1].ms >= 900, 'begin waited for the in-flight issuance (shared hold before the exclusive lock)');
  eq(count(`SELECT count(*) FROM public.api_tokens WHERE user_id=${q(C.id)} AND revoked_at IS NULL`), 0, 'the token issued during the race is revoked by begin');
  fails(() => asUser(C, `SELECT public.issue_api_token('clipper','after')`), /ACCOUNT_DELETION_PENDING/, 'issuance after begin is refused');
  const dupBegin = asUser(A, `SELECT public.account_erase_begin(${q(C.id)})`);
  eq([dupBegin.ok, dupBegin.existing, dupBegin.step], [true, true, 'fenced'], 'begin is idempotent');

  // ── 4. the fence after begin ──────────────────────────────────────────────────────────────────
  eq(count(`SELECT count(*) FROM public.feature_grant WHERE user_id=${q(C.id)}`) + count(`SELECT count(*) FROM public.user_spend_limit WHERE user_id=${q(C.id)}`)
     + count(`SELECT count(*) FROM public.channel_binding WHERE user_id=${q(C.id)}`), 0, 'grants, limits and bindings are gone');
  eq(count(`SELECT count(*) FROM pa_materializer_private.device_grant WHERE user_id=${q(C.id)} AND revoked_at IS NULL`), 0, 'device grants are revoked');
  eq(db.json(`SELECT tenant_scope FROM public.service_principal WHERE token_hash=${q(multiHash)}`), { users: [A.id] }, 'C is removed from the multi-tenant scope');
  eq(db.json(`SELECT jsonb_build_array(tenant_scope, revoked_at IS NOT NULL) FROM public.service_principal WHERE token_hash=${q(soloHash)}`), [{ users: [] }, true], 'the single-tenant principal loses C and is revoked');
  eq(service(`SELECT public.resolve_api_token(${q(sha256(C.token))}) -> 'code'`), 'NOT_FOUND', 'C\'s personal token no longer resolves');
  eq(count(`SELECT count(*) FROM auth.sessions WHERE user_id=${q(C.id)}`) + count(`SELECT count(*) FROM auth.refresh_tokens WHERE user_id=${q(C.id)}`), 0, 'sessions and refresh tokens are deleted');
  ok(db.sql(`SELECT banned_until > now() + interval '50 years' AND banned_until < 'infinity' FROM auth.users WHERE id=${q(C.id)}`) === 't', 'C is banned with a finite timestamp');
  eq(db.sql(`SELECT state || '/' || (lease_token IS NULL) FROM public.knowledge_job WHERE id=${q(C.job)}`), 'cancelled/true', 'C\'s leased extraction job is cancelled without a lease');
  eq(db.sql(`SELECT state || '/' || (lease_token IS NULL) || '/' || error_code FROM public.knowledge_grain_job WHERE user_id=${q(C.id)} AND item_id=${q(C.item)}`), 'failed/true/ACCOUNT_DELETION', 'C\'s grain job is retired without a lease');
  fails(() => service(`SELECT public.knowledge_extract_job_complete(${q(C.job)}, ${q(C.request)}, '{}')`), /ACCOUNT_DELETION_PENDING/, 'a late extraction completion is refused');
  db.sql(`INSERT INTO public.knowledge_job(user_id,item_id,kind,dedupe_key,payload) VALUES (${q(C.id)},${q(C.item)},'extract','extract2:${C.nonce}',${qj({ capture_epoch: 1 })})`);
  ok(!JSON.stringify(service(`SELECT public.knowledge_extract_jobs_claim(5, 60)`)).includes(C.id), 'claims skip C');
  eq(service(`SELECT public.spend_reserve(${q(C.id)}, 'llm_text', 10, ${q(randomUUID())}, 1) -> 'code'`), 'ACCOUNT_DELETION_PENDING', 'spend admission refuses C');
  // Agent gateway writes during erasure are refused by the hold (a late audit write, a late rate take, a late idempotent write).
  fails(() => service(`SELECT public.agent_call_observe(${q(C.id)}, ${q(cAgentToken)}, 'pa.late', true, NULL, 1)`), /ACCOUNT_DELETION_PENDING/, 'a late agent call-log write is refused');
  fails(() => service(`SELECT public.agent_rate_take(${q(C.id)}, ${q(cAgentToken)}, 'read', date_trunc('minute', now()), 100)`), /ACCOUNT_DELETION_PENDING/, 'a late rate take is refused');
  fails(() => service(`SELECT public.agent_goal_create(${q(C.id)}, ${q(cAgentToken)}, 'erase-late', ${q(sha256('late'))}, 'late', 'inbox', NULL, NULL, NULL, NULL, NULL, NULL)`), /ACCOUNT_DELETION_PENDING/, 'a late idempotent write is refused');
  eq(service(`SELECT public.resolve_api_token(${q(sha256(`agent-${C.nonce}`))}) -> 'code'`), 'NOT_FOUND', 'C\'s agent token no longer resolves');
  eq(service(`SELECT public.llm_usage_record(${qj([{ call_id: randomUUID(), attempt: 1, task: 'title', config_version: 1, provider_id: 'p', model: 'm', ok: true, price_version: 1, latency_ms: 1, user_id: C.id }])}) -> 'dropped_deleted'`), 1, 'a late usage write-back for C is dropped');
  fails(() => asUser(C, `INSERT INTO public.goals(user_id,title) VALUES (${q(C.id)}, 'late')`), /row-level security|permission denied/, 'C\'s direct writes hit the RESTRICTIVE fence');
  eq(asUser(A, `INSERT INTO public.goals(user_id,title) VALUES (${q(A.id)}, 'a still writes') RETURNING to_jsonb(title)`), 'a still writes', 'A writes normally');
  fails(() => db.asUser(C.id, 'authenticated', 'SELECT public.account_deletion_request_guard()'), /ACCOUNT_DELETION_PENDING/, 'the pre-request guard refuses C');
  db.asUser(A.id, 'authenticated', 'SELECT public.account_deletion_request_guard()'); db.asUser(null, 'anon', 'SELECT public.account_deletion_request_guard()');
  passed += 1;
  fails(() => asUser(A, `SELECT public.admin_register_service_principal('scheduler', ${q(sha256(`late-${C.nonce}`))}, ${qj({ users: [C.id] })}, 'late')`), /ACCOUNT_DELETION_PENDING/, 'no principal can be registered for C');

  // ── 5. oracle: a plain user learns nothing about deletion state ───────────────────────────────
  const probe = uuid => { try { return JSON.stringify(asUser(F, `SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]') FROM public.search_grains(${q(uuid)}, 'grain', 5) s`)); } catch (e) { return errorText(e).replace(/[0-9a-f-]{36}/g, 'U'); } };
  const adminProbe = uuid => { try { return JSON.stringify(asUser(F, `SELECT public.admin_grant_feature(${q(uuid)}, 'translate')`)); } catch (e) { return errorText(e).replace(/[0-9a-f-]{36}/g, 'U'); } };
  const randomId = randomUUID();
  eq(probe(C.id), probe(randomId), 'search for an erasing user looks exactly like any inaccessible uuid');
  eq(adminProbe(C.id), adminProbe(randomId), 'an admin RPC probe looks exactly like any inaccessible uuid');
  fails(() => service(`SELECT count(*) FROM public.search_grains(${q(C.id)}, 'grain', 5)`), /ACCOUNT_DELETION_PENDING/, 'service-role search for C is refused');
  ok(Number(asUser(A, `SELECT count(*) FROM public.search_grains(${q(A.id)}, ${q(A.needle)}, 5)`)) >= 1, 'A\'s own authenticated search still returns rows');
  ok(Number(service(`SELECT count(*) FROM public.search_grains(${q(A.id)}, ${q(A.needle)}, 5)`)) >= 1, 'service-role search for A still returns rows');

  // ── 6. HTTP: the real PostgREST returns 410 for C only ────────────────────────────────────────
  const supabase = await startLocalSupabase({ database: db.name });
  try {
    const rpc = async (token, fn, body) => (await fetch(`${supabase.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: supabase.anonKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    eq(await rpc(supabase.userToken(C.id, C.email), 'account_deletion_self_pending', {}), 410, 'PostgREST answers C with HTTP 410');
    eq(await rpc(supabase.userToken(A.id, A.email), 'account_deletion_self_pending', {}), 200, 'A is served normally');
    eq(await rpc(supabase.anonKey, 'account_deletion_self_pending', {}), 200, 'anonymous requests are served normally');
    eq(await rpc(supabase.serviceKey, 'account_erase_status', { p_user: C.id }), 200, 'service_role is served normally');
    eq((await fetch(`${supabase.url}/auth/v1/user`, { headers: { authorization: `Bearer ${supabase.userToken(C.id, C.email)}` } })).status, 403, 'a banned account cannot load its user');
  } finally { await supabase.stop?.(); }

  // ── 7. B (Brain) and E (granted then revoked) stop at BRAIN_ERASE_REQUIRED ────────────────────
  eq(asUser(A, `SELECT public.account_erase_begin(${q(B.id)}) -> 'ok'`), true, 'B is fenced');
  eq(step(B, 'drained').ok, true, 'B drains');
  eq(step(B, 'brain_cleared').code, 'BRAIN_ERASE_REQUIRED', 'B stops: Brain use without a worker enrollment stays required (the enrolled path: test-brain-erase-channel-db.mjs)');
  ok(count(`SELECT count(*) FROM public.saved_urls WHERE user_id=${q(B.id)}`) > 0 && count(`SELECT count(*) FROM brain_machine_private.job WHERE user_id=${q(B.id)}`) > 0, 'B\'s content is untouched');
  fails(() => service(`SELECT public.brain_machine_health(${q(B.id)})`), /ACCOUNT_DELETION_PENDING/, 'Brain service paths are held for B');
  eq(asUser(A, `SELECT public.admin_grant_feature(${q(E.id)}, 'brain_machine') -> 'ok'`), true, 'E granted brain_machine');
  eq(asUser(A, `SELECT public.admin_revoke_feature(${q(E.id)}, 'brain_machine') -> 'ok'`), true, 'and revoked again');
  eq(asUser(A, `SELECT public.account_erase_begin(${q(E.id)}) -> 'ok'`), true, 'E is fenced');
  step(E, 'drained');
  eq(step(E, 'brain_cleared').code, 'BRAIN_ERASE_REQUIRED', 'a past brain grant (audit history) also stops the erase');

  // ── 8. C: full erase, with an injected failure, late rows and the ledger ──────────────────────
  const others = { A: ownedCounts(A.id), B: ownedCounts(B.id) };
  eq(step(C, 'drained').ok, true, 'C drains');
  eq(step(C, 'brain_cleared').ok, true, 'C was never enrolled');
  eq(step(C, 'auth_erased').code, 'STEP_OUT_OF_ORDER', 'steps cannot be skipped');
  db.sql(`CREATE OR REPLACE FUNCTION public.p6a_test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECTED'; END $$;
    CREATE TRIGGER p6a_boom BEFORE DELETE ON public.user_settings FOR EACH ROW EXECUTE FUNCTION public.p6a_test_boom();`);
  fails(() => step(C, 'pa_erased'), /INJECTED/, 'a failure inside pa_erased aborts the step');
  eq(status(C).step, 'brain_cleared', 'and leaves the progress unchanged');
  ok(count(`SELECT count(*) FROM public.saved_urls WHERE user_id=${q(C.id)}`) > 0, 'nothing was deleted by the failed attempt');
  db.sql(`DROP TRIGGER p6a_boom ON public.user_settings; DROP FUNCTION public.p6a_test_boom();`);
  const erased = step(C, 'pa_erased');
  eq(erased.ok, true, `pa_erased succeeds on retry: ${JSON.stringify(erased.code || '')}`);
  eq(step(C, 'pa_erased').already, true, 'repeating a step is a no-op');
  // Late NO ACTION child between pa_erased and auth_erased; late FK-free row after auth_erased.
  db.sql(`INSERT INTO public.app_state(user_id,key,value) VALUES (${q(C.id)},'late-key','{}')`);
  eq(step(C, 'auth_erased').ok, true, 'auth_erased sweeps the late NO ACTION row and deletes the account');
  eq(count(`SELECT count(*) FROM auth.users WHERE id=${q(C.id)}`), 0, 'auth.users has no C');
  db.sql(`INSERT INTO public.strategic_radar_signals(user_id,signal_id,fingerprint,source_type,source_ref,observed_at,title,summary,confidence,first_seen_at,last_seen_at)
    VALUES (${q(C.id)},'late','late','manual','late',now(),'late','late',0.5,now(),now())`);
  ok(count(`SELECT count(*) FROM public.strategic_radar_signals WHERE user_id=${q(C.id)}`) === 1, 'a late FK-free row exists before completion');
  // Ledger: intent persisted once; record requires the same epoch.
  const intent = service(`SELECT public.account_erase_ledger_intent(${q(C.id)}, 2)`);
  ok(intent.ok && intent.ledger_target_epoch === 2 && /^[0-9a-f-]{36}$/.test(intent.ledger_operation_id), 'ledger intent persisted with a UUID operation');
  const again = service(`SELECT public.account_erase_ledger_intent(${q(C.id)}, 7)`);
  eq([again.ledger_target_epoch, again.ledger_operation_id], [2, intent.ledger_operation_id], 'a retry returns the identical intent');
  eq(service(`SELECT public.account_erase_record_ledger(${q(C.id)}, 3) -> 'code'`), 'LEDGER_EPOCH_MISMATCH', 'a different epoch is refused');
  eq(service(`SELECT public.account_erase_record_ledger(${q(C.id)}, 2) -> 'ok'`), true, 'the ledger epoch is recorded');
  eq(service(`SELECT public.account_erase_record_ledger(${q(C.id)}, 2) -> 'already'`), true, 'recording again is idempotent');
  const done = step(C, 'completed');
  eq(done.ok, true, `completed: ${JSON.stringify(done.code || '')}`);
  eq(count(`SELECT count(*) FROM public.strategic_radar_signals WHERE user_id=${q(C.id)}`), 0, 'the completion sweep removes the late FK-free row');
  const cAfter = ownedCounts(C.id);
  eq(Object.entries(cAfter).filter(([, n]) => n > 0), [], 'C has no rows left in any plan relation');
  eq(['agent_call_log', 'agent_idempotency', 'agent_rate_bucket'].map(t => count(`SELECT count(*) FROM public.${t} WHERE user_id=${q(C.id)}`)), [0, 0, 0], 'the three agent tables are empty for C');
  eq(ownedCounts(A.id), others.A, 'A\'s rows are exactly unchanged');
  eq(ownedCounts(B.id), others.B, 'B\'s rows are exactly unchanged');
  const record = status(C);
  eq([record.step, record.brain_state, record.ledger_epoch], ['completed', 'never_enrolled', 2], 'the deletion record is kept');
  const recordText = JSON.stringify(record).toLowerCase();
  for (const marker of [C.email, C.title, C.url, C.channelId, `tg${C.nonce}`].map(s => s.toLowerCase())) ok(!recordText.includes(marker), `the record holds no content (${marker.slice(0, 12)}…)`);
  eq(count(`SELECT count(*) FROM public.audit_log WHERE event <> 'account.erase_begun' AND (payload::text LIKE ${q(`%${C.id}%`)} OR payload::text LIKE ${q(`%tg${C.nonce}%`)})`), 0,
    'admin audit rows no longer name C or C\'s channel id');
  eq(count(`SELECT count(*) FROM public.service_principal WHERE tenant_scope -> 'users' ? ${q(C.id)}`), 0, 'no principal scope names C');
  // After completion: nothing can recreate C.
  fails(() => service(`SELECT public.llm_test_reserve(${q(C.id)})`), /ACCOUNT_DELETION_PENDING/, 'llm_test_reserve cannot recreate a row for the erased user');
  fails(() => asUser(A, `SELECT public.admin_register_service_principal('scheduler', ${q(sha256(`post-${C.nonce}`))}, ${qj({ users: [C.id] })}, 'post')`), /ACCOUNT_DELETION_PENDING/, 'no principal for the erased user');

  // ── 9. lock order: a holder of a job row lock (taken after the hold) does not deadlock begin ───
  const G = newUser('golf'); importArticle(G);
  const gJob = randomUUID();
  db.sql(`INSERT INTO public.knowledge_job(id,user_id,item_id,kind,dedupe_key,payload) VALUES (${q(gJob)},${q(G.id)},${q(G.item)},'extract','g:${G.nonce}',${qj({ capture_epoch: 1 })})`);
  const lockOrder = await Promise.all([
    session(`SET ROLE service_role; BEGIN; SELECT account_erase_inner.hold(${q(G.id)}); SELECT 1 FROM public.knowledge_job WHERE id=${q(gJob)} FOR UPDATE; SELECT pg_sleep(1.5); COMMIT;`),
    new Promise(r => setTimeout(r, 300)).then(() => session(`${claims(A)} SET ROLE authenticated; SELECT public.account_erase_begin(${q(G.id)}) ->> 'ok';`)),
  ]);
  ok(lockOrder.every(s => s.code === 0) && lockOrder[1].out.endsWith('true'), `completion-style holder and begin finish without deadlock: ${lockOrder.map(s => s.err).join(' | ')}`);
  // A grain claim that locked and leased a still-queued job while begin runs: begin waits for the row,
  // re-checks it and retires it, so no lease survives the fence (the drain can never hang on it).
  const H = newUser('hotel'); importArticle(H);
  db.sql(`INSERT INTO public.knowledge_grain_job(user_id,item_id,revision_id,state) VALUES (${q(H.id)},${q(H.item)},${q(H.revision)},'queued')
    ON CONFLICT (user_id,item_id) DO UPDATE SET state='queued', lease_token=NULL, lease_until=NULL`);
  const claimRace = await Promise.all([
    session(`BEGIN; SELECT 1 FROM public.knowledge_grain_job WHERE user_id=${q(H.id)} AND state='queued' FOR UPDATE;
      UPDATE public.knowledge_grain_job SET state='leased', lease_token=gen_random_uuid(), lease_until=now()+interval '5 minutes' WHERE user_id=${q(H.id)};
      SELECT pg_sleep(1.5); COMMIT;`),
    new Promise(r => setTimeout(r, 300)).then(() => session(`${claims(A)} SET ROLE authenticated; SELECT public.account_erase_begin(${q(H.id)}) ->> 'ok';`)),
  ]);
  ok(claimRace.every(s => s.code === 0) && claimRace[1].out.endsWith('true'), `claim and begin finish: ${claimRace.map(s => s.err).join(' | ')}`);
  eq(db.sql(`SELECT string_agg(state || '/' || (lease_token IS NULL), ',') FROM public.knowledge_grain_job WHERE user_id=${q(H.id)}`), 'failed/true', 'the job leased during begin is retired');
  eq(step(H, 'drained').ok, true, 'and the drain completes');
  const writers = await Promise.all([0, 1].map(i => session(`${claims(F)} SET ROLE authenticated; SELECT public.issue_api_token('clipper', 'w${i}') ->> 'ok';`)));
  ok(writers.every(s => s.code === 0 && s.out.endsWith('true')), 'two concurrent issuances for one user both succeed (shared holds)');

  // ── 10. rollback restores everything (separate database) ──────────────────────────────────────
  const rb = await createDatabase(repoRoot);
  try {
    for (const later of laterRollbacks) rb.sql(later);
    rb.sql(rollback);
    eq(rb.sql(`SELECT count(*) FROM pg_namespace WHERE nspname IN ('account_erase_private','account_erase_inner')`), '0', 'rollback removes the schemas');
    eq(rb.sql(`SELECT count(*) FROM pg_policies WHERE policyname='account_deletion_fence'`), '0', 'rollback removes the fence policies');
    ok(rb.sql(`SELECT prosrc FROM pg_proc WHERE oid='public.brain_machine_health(uuid)'::regprocedure`).indexOf('account_erase_inner') === -1, 'wrapped functions are back in public');
    ok(rb.sql(`SELECT has_function_privilege('service_role','public.brain_machine_health(uuid)','EXECUTE')`) === 't', 'with their grants');
    rb.sql(migration);
    for (const later of laterMigrations) rb.sql(later);
    eq(rb.sql(`SELECT count(*) FROM account_erase_private.wrapped`), db.sql(`SELECT count(*) FROM account_erase_private.wrapped`), 're-applying after rollback restores the same wrappers');
    fails(() => { rb.sql(`INSERT INTO public.user_deletion(user_id,requested_by,step) VALUES (gen_random_uuid(), gen_random_uuid(), 'fenced')`); rb.sql(rollback); }, /P6A_ROLLBACK_REFUSED/, 'rollback refuses while a deletion record exists');
  } finally { rb.drop(); }

  console.log(`account erase gates: ${passed} assertions passed`);
} finally {
  db.drop();
}
