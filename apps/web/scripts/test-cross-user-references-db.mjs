import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { realMigrationSteps, recordVersion, PSQL_VARIABLES } from './bridge/local-schema.mjs';

// Disposable local PostgreSQL only. No application environment, credentials, provider or production
// database. All articles are synthetic.
// Proves P0-a4 (second-user design §3.1): a child row that carries user_id can only reference a parent
// row of the same owner, and the service-role retrieval RPCs filter every joined user_id table by
// p_user. The whole real migration chain is applied (bridge/local-schema.mjs) without the P0-a4
// migration, the leak is reproduced against the pre-P0-a4 functions, and the migration is then
// applied: pre-check refusal on dirty data, clean apply, idempotent re-apply, rejected cross-user
// writes, isolated searches, rollback.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_xuser_refs_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439',
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name, ...PSQL_VARIABLES];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, `Expected SQL failure: ${statement.slice(0, 120)}`);
  const text = String(failure.stderr || failure.message);
  assert.match(text, pattern);
  return text;
};
const MIGRATION_NAME = '20261010130000_cross_user_references.sql';
const migration = `../../../supabase/migrations/${MIGRATION_NAME}`;
const rollback = `../../../supabase/rollbacks/${MIGRATION_NAME}`;
const alice = randomUUID(), bob = randomUUID();
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  // The real chain, every migration except the one under test (the pre-P0-a4 schema and functions).
  const steps = (await realMigrationSteps(repo)).filter(step => step.name !== `supabase/${MIGRATION_NAME}`);
  assert.equal(steps.length + 1, (await realMigrationSteps(repo)).length, 'the P0-a4 migration must be part of the chain');
  for (const step of steps) {
    sql(step.sql.replaceAll('alter database postgres set', `alter database ${database} set`));
    if (step.version) sql(recordVersion(step.version));
  }
  sql(`INSERT INTO auth.users(id,email) VALUES (${q(alice)},'a@synthetic.test'),(${q(bob)},'b@synthetic.test');
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(alice)},1),(${q(bob)},1);`);

  // One synthetic article per owner through the legacy import (saved_urls → content_item → current revision).
  const article = (who, token) => {
    const saved = randomUUID(), url = `https://synthetic.test/${who.slice(0, 8)}/${saved}`;
    const title = `${token} title`, body = `${token} body text about ${token}. `.repeat(6);
    sql(`INSERT INTO public.saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},${q(title)},${q(body)})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM public.saved_urls s WHERE id=${q(saved)}`);
    const result = JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},1)`));
    assert.equal(result.ok, true, JSON.stringify(result));
    const item = sql(`SELECT id FROM public.content_item WHERE saved_url_id=${q(saved)} AND user_id=${q(who)}`);
    const revision = sql(`SELECT current_revision_id FROM public.content_item WHERE id=${q(item)}`);
    const canonical = sql(`SELECT canonical_id FROM public.content_item WHERE id=${q(item)}`);
    const titleNorm = sql(`SELECT title_norm FROM public.content_item WHERE id=${q(item)}`);
    const urlNorm = sql(`SELECT url_norm FROM public.content_item WHERE id=${q(item)}`);
    assert.ok(item && revision && canonical);
    return { who, saved, url, title, body, item, revision, canonical, titleNorm, urlNorm, token };
  };
  const unit = (i) => `[${Array.from({ length: 1024 }, (_, k) => (k === i ? 1 : 0)).join(',')}]`;
  const grain = (owner, target, ordinal, text, embeddingIndex) => {
    const id = randomUUID();
    sql(`INSERT INTO public.grain(id,user_id,content_item_id,revision_id,ordinal,kind,text,embedding)
      VALUES(${q(id)},${q(owner)},${q(target.item)},${q(target.revision)},${ordinal},'claim',${q(text)},${q(unit(embeddingIndex))}::vector)`);
    return id;
  };
  const A = article(alice, 'alphasecret'), B = article(bob, 'bravopublic');
  // Alice's own grain and Bob's own grain (positive controls).
  grain(alice, A, 1, 'alphasecret claim owned by alice', 1);
  grain(bob, B, 1, 'bravopublic claim owned by bob', 2);
  // The attack: a Bob-owned grain that points at Alice's article and revision. Today the grain policy
  // looks only at grain.user_id and the single-column FK does not check ownership, so this row exists.
  const crossGrain = grain(bob, A, 7, 'alphasecret leaked through a bob grain', 1);
  // A Bob-owned content_item pointing at Alice's saved_urls row (implicit reference, no FK today).
  const crossItem = randomUUID();
  sql(`INSERT INTO public.content_item(id,canonical_id,user_id,saved_url_id,title_norm,url_norm) VALUES(${q(crossItem)},${q(randomUUID())},${q(bob)},${q(A.saved)},'bob shadow of alice',${q(A.urlNorm)})`);

  const asBob = statement => sql(`SET ROLE service_role; ${statement}`);
  const aliceMarkers = [A.saved, A.item, A.canonical, A.titleNorm, A.urlNorm, A.url, 'alphasecret'];
  const assertNoAlice = (label, text) => {
    for (const marker of aliceMarkers) assert.ok(!String(text).includes(marker), `${label} leaked Alice's ${marker}: ${String(text).slice(0, 300)}`);
  };
  const lexical = who => asBob(`SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') FROM public.search_grains(${q(who)},'alphasecret',10) h`);
  const vector = who => asBob(`SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') FROM public.search_grains_vector(${q(who)},${q(unit(1))},10) h`);
  const search = (who, query, machine = false) => asBob(`SELECT public.knowledge_search(${q(who)},${q(query)},20,'{}'::jsonb,${machine})`);
  const semantic = who => asBob(`SELECT public.knowledge_semantic_search(${q(who)},${q(unit(1))},20,1.5,'{}'::jsonb,'{}'::uuid[],false)`);
  const briefing = (who, saved) => asBob(`SELECT public.knowledge_briefing_sources(${q(who)},ARRAY[${q(saved)}]::uuid[],false)`);
  const activity = who => asBob(`SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.knowledge_activity(${q(who)},current_date - 30,current_date + 1) a`);

  // 1. Leak reproduction on the pre-P0-a4 functions. search_grains / search_grains_vector join
  // content_item on id alone and return the parent's title, url and canonical id for Bob's grain.
  const leakedLexical = JSON.parse(lexical(bob)), leakedVector = JSON.parse(vector(bob));
  assert.equal(leakedLexical.length, 1); assert.equal(leakedLexical[0].grain_id, crossGrain);
  assert.deepEqual([leakedLexical[0].item_title, leakedLexical[0].item_url, leakedLexical[0].canonical_id], [A.titleNorm, A.urlNorm, A.canonical]);
  assert.ok(leakedVector.some(h => h.grain_id === crossGrain && h.canonical_id === A.canonical && h.item_url === A.urlNorm));
  console.log('LEAK REPRODUCED (pre-P0-a4): search_grains / search_grains_vector returned Alice\'s title_norm, url_norm and canonical_id for a Bob-owned grain.');
  // The plpgsql RPCs already filter every joined table by p_user: no reproduction there (documented).
  for (const [label, text] of [['knowledge_search', search(bob, 'alphasecret')], ['knowledge_search(machine)', search(bob, 'alphasecret', true)],
    ['knowledge_semantic_search', semantic(bob)], ['knowledge_briefing_sources', briefing(bob, A.saved)], ['knowledge_activity', activity(bob)]]) {
    assertNoAlice(`pre-P0-a4 ${label}`, text);
  }
  console.log('NO LEAK (pre-P0-a4): knowledge_search, knowledge_semantic_search, knowledge_briefing_sources, knowledge_activity returned none of Alice\'s metadata for p_user = Bob.');

  // 2. The migration refuses to apply while cross-user references exist, naming each pair and count.
  const precheck = fails(file(migration), /CROSS_USER_REFERENCE_PRECHECK/);
  assert.match(precheck, /public\.grain\.content_item_id -> public\.content_item\.id: 1/);
  assert.match(precheck, /public\.content_item\.saved_url_id -> public\.saved_urls\.id: 1/);
  // The Bob grain also points at Alice's revision (no FK on grain.revision_id today): a third dirty pair.
  assert.match(precheck, /public\.grain\.revision_id -> public\.knowledge_content_revision\.id: 1/);
  assert.equal(sql(`SELECT count(*) FROM pg_constraint WHERE conname LIKE 'xuser_%'`), '0', 'a refused apply leaves nothing behind');
  assert.equal(sql(`SELECT to_regprocedure('public.assert_same_owner()') IS NULL`), 't');

  // 3. Clean, apply, re-apply.
  sql(`DELETE FROM public.grain WHERE id=${q(crossGrain)}; DELETE FROM public.content_item WHERE id=${q(crossItem)};`);
  sql(file(migration)); sql(file(migration));
  const fkCount = Number(sql(`SELECT count(*) FROM pg_constraint WHERE conname LIKE 'xuser_%' AND contype='f'`));
  const triggerCount = Number(sql(`SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'assert_same_owner_%' AND NOT tgisinternal`));
  assert.equal(fkCount, 18, 'composite owner FKs');
  assert.equal(triggerCount, 11, 'owner-assertion triggers');
  assert.equal(sql(`SELECT count(*) FROM pg_constraint WHERE conname='grain_content_item_id_fkey'`), '1', 'the pre-existing FK stays');
  for (const index of ['uq_saved_urls_user_id', 'uq_tasks_user_id', 'uq_knowledge_rule_score_user_id', 'uq_pa_source_version_user_id']) {
    assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname=${q(index)}`), '1', index);
  }
  assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE schemaname='brain_machine_private' AND indexname='uq_brain_machine_job_user_id'`), '1');
  assert.equal(sql(`SELECT count(*) FROM pg_constraint WHERE convalidated = false AND conname LIKE 'xuser_%'`), '0', 'every added FK is validated');

  // 4. Cross-user writes are rejected: composite FK pairs and trigger pairs, insert and update.
  // Triggers run before constraints, so the revision owner trigger answers first when both differ...
  fails(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES(${q(bob)},${q(A.item)},${q(A.revision)},9,'claim','again')`,
    /CROSS_USER_REFERENCE/);
  // ...and the composite FK rejects a foreign content_item on its own (Bob's revision, Alice's item).
  fails(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES(${q(bob)},${q(A.item)},${q(B.revision)},9,'claim','again')`,
    /violates foreign key constraint "xuser_grain_content_item_fk"/);
  const bobGrain = sql(`SELECT id FROM public.grain WHERE user_id=${q(bob)} LIMIT 1`);
  fails(`UPDATE public.grain SET content_item_id=${q(A.item)}, ordinal=99 WHERE id=${q(bobGrain)}`, /violates foreign key constraint "xuser_grain_content_item_fk"/);
  // The revision reference on grain has no FK at all today; the trigger asserts the owner when the parent exists.
  fails(`UPDATE public.grain SET revision_id=${q(A.revision)} WHERE id=${q(bobGrain)}`, /CROSS_USER_REFERENCE/);
  fails(`INSERT INTO public.content_item(canonical_id,user_id,saved_url_id,title_norm) VALUES(${q(randomUUID())},${q(bob)},${q(A.saved)},'shadow')`, /CROSS_USER_REFERENCE/);
  fails(`INSERT INTO public.knowledge_reading_outcome(user_id,saved_id) VALUES(${q(bob)},${q(A.saved)})`, /violates foreign key constraint "xuser_knowledge_reading_outcome_saved_fk"/);
  // Dangling references stay allowed where no FK existed before (the trigger checks owners, not existence).
  sql(`UPDATE public.grain SET revision_id=${q(randomUUID())} WHERE id=${q(bobGrain)}; UPDATE public.grain SET revision_id=${q(B.revision)} WHERE id=${q(bobGrain)};`);
  // Same-owner writes keep working (positive control), including the self-reference on goals.
  const goalA = randomUUID(), goalB = randomUUID();
  sql(`INSERT INTO public.goals(id,user_id,title) VALUES(${q(goalA)},${q(alice)},'alice goal'),(${q(goalB)},${q(bob)},'bob goal')`);
  fails(`UPDATE public.goals SET parent_goal_id=${q(goalA)} WHERE id=${q(goalB)}`, /CROSS_USER_REFERENCE/);
  const goalB2 = randomUUID();
  sql(`INSERT INTO public.goals(id,user_id,title,parent_goal_id) VALUES(${q(goalB2)},${q(bob)},'bob child goal',${q(goalB)})`);
  assert.equal(sql(`SELECT parent_goal_id FROM public.goals WHERE id=${q(goalB2)}`), goalB);

  // 5. Retrieval as Bob returns none of Alice's metadata; Bob's own data still returns.
  for (const [label, text] of [['search_grains', lexical(bob)], ['search_grains_vector', vector(bob)], ['knowledge_search', search(bob, 'alphasecret')],
    ['knowledge_search(machine)', search(bob, 'alphasecret', true)], ['knowledge_semantic_search', semantic(bob)],
    ['knowledge_briefing_sources', briefing(bob, A.saved)], ['knowledge_activity', activity(bob)]]) {
    assertNoAlice(`post-P0-a4 ${label}`, text);
  }
  assert.deepEqual(JSON.parse(lexical(bob)), []);
  const bobLexical = JSON.parse(asBob(`SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') FROM public.search_grains(${q(bob)},'bravopublic',10) h`));
  assert.equal(bobLexical.length, 1); assert.equal(bobLexical[0].canonical_id, B.canonical); assert.equal(bobLexical[0].item_url, B.urlNorm);
  const bobVector = JSON.parse(asBob(`SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') FROM public.search_grains_vector(${q(bob)},${q(unit(2))},10) h`));
  assert.deepEqual(bobVector.map(h => h.canonical_id), [B.canonical]);
  assert.deepEqual(JSON.parse(search(bob, 'bravopublic')).map(h => h.saved_id), [B.saved]);
  assert.deepEqual(JSON.parse(asBob(`SELECT public.knowledge_semantic_search(${q(bob)},${q(unit(2))},20,1.5,'{}'::jsonb,'{}'::uuid[],false)`)).map(h => h.saved_id), [B.saved]);
  assert.deepEqual(JSON.parse(briefing(bob, B.saved)).map(h => h.saved_id), [B.saved]);
  // Alice still sees her own article and grain through the same functions (shape unchanged).
  const aliceLexical = JSON.parse(lexical(alice));
  assert.equal(aliceLexical.length, 1);
  assert.deepEqual(Object.keys(aliceLexical[0]).sort(), ['canonical_id', 'content_item_id', 'grain_id', 'item_title', 'item_url', 'kind', 'ordinal', 'quote', 'rank', 'text']);
  assert.deepEqual(Object.keys(JSON.parse(vector(alice))[0]).sort(), ['canonical_id', 'content_item_id', 'distance', 'grain_id', 'item_title', 'item_url', 'kind', 'ordinal', 'quote', 'text']);
  assert.deepEqual(JSON.parse(search(alice, 'alphasecret')).map(h => h.saved_id), [A.saved]);
  // The retrieval functions stay service-only / RLS-governed exactly as before (no grant changes).
  assert.equal(sql(`SELECT has_function_privilege('authenticated','public.knowledge_search(uuid,text,integer,jsonb,boolean)','execute')`), 'f');
  assert.equal(sql(`SELECT has_function_privilege('service_role','public.search_grains(uuid,text,integer)','execute')`), 't');

  // 6. Rollback removes only what the migration added and restores the previous function bodies.
  sql(file(rollback)); sql(file(rollback));
  assert.equal(sql(`SELECT count(*) FROM pg_constraint WHERE conname LIKE 'xuser_%'`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'assert_same_owner_%' AND NOT tgisinternal`), '0');
  assert.equal(sql(`SELECT to_regprocedure('public.assert_same_owner()') IS NULL`), 't');
  assert.equal(sql(`SELECT count(*) FROM pg_constraint WHERE conname='grain_content_item_id_fkey'`), '1');
  assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE indexname IN ('uq_saved_urls_user_id','uq_tasks_user_id','uq_knowledge_rule_score_user_id','uq_pa_source_version_user_id','uq_brain_machine_job_user_id')`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE indexname IN ('uq_content_item_user_id','life_completion_goals_owner_id')`), '2', 'pre-existing owner indexes stay');
  assert.ok(!sql(`SELECT pg_get_functiondef('public.search_grains(uuid,text,integer)'::regprocedure)`).includes('c.user_id = p_user_id'), 'rollback restores the 20261008100000 body');
  sql(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES(${q(bob)},${q(A.item)},${q(A.revision)},11,'claim','allowed again after rollback')`);
  console.log('PASS: cross-user references are refused by pre-check, then by 18 composite owner FKs and 11 owner triggers; search_grains/search_grains_vector filter content_item by p_user; the other retrieval RPCs stay isolated; rollback is clean.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
