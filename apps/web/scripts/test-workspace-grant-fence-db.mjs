import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { realMigrationSteps, recordVersion, PSQL_VARIABLES } from './bridge/local-schema.mjs';

// Disposable local PostgreSQL only. No application environment, credentials, provider or production
// database. All rows are synthetic.
// Proves P0-b2-B (second-user design §3.2, workspaces paragraph): the `workspaces` feature grant is
// enforced at the database boundary, so direct PostgREST calls cannot enter a workspace without it.
// The whole real migration chain is applied without the fence, the open path is reproduced (a user
// without the grant creates a workspace), then the fence is applied (twice: idempotent) and every
// path into a workspace is exercised as `authenticated` with JWT claims: creating a workspace, being
// added (or moved) as a member, assigning workspace_id on content_item / grain, and the membership
// helpers my_workspace_ids() / my_writable_workspace_ids(). Finally the rollback restores the
// pre-fence behaviour and the fence re-applies cleanly.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_ws_grant_fence_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439',
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name, ...PSQL_VARIABLES];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
// One PostgREST-shaped request: JWT claims for `user`, role authenticated, one statement.
const as = (user, statement) => sql(`DO $c$ BEGIN PERFORM set_config('request.jwt.claims', ${q(JSON.stringify({ sub: user, role: 'authenticated' }))}, false); END $c$;
  SET ROLE authenticated; ${statement}`);
const refused = (user, statement, label) => {
  let failure; try { as(user, statement); } catch (error) { failure = error; }
  assert.ok(failure, `Expected refusal: ${label}`);
  assert.match(String(failure.stderr || failure.message), /row-level security|permission denied/, label);
};
const rows = (user, statement) => as(user, statement).split('\n').filter(Boolean);
const MIGRATION_NAME = '20261020110000_workspace_grant_fence.sql';
const migration = `../../../supabase/migrations/${MIGRATION_NAME}`;
const rollback = `../../../supabase/rollbacks/${MIGRATION_NAME}`;
const owner = randomUUID(), colleague = randomUUID(), outsider = randomUUID();
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  const all = await realMigrationSteps(repo);
  const steps = all.filter(step => step.name !== `supabase/${MIGRATION_NAME}`);
  assert.equal(steps.length + 1, all.length, 'the workspace grant fence migration must be part of the chain');
  for (const step of steps) {
    sql(step.sql.replaceAll('alter database postgres set', `alter database ${database} set`));
    if (step.version) sql(recordVersion(step.version));
  }
  // owner and colleague hold the workspaces grant; outsider (the second user, B) does not.
  sql(`INSERT INTO auth.users(id,email) VALUES (${q(owner)},'a@synthetic.test'),(${q(colleague)},'c@synthetic.test'),(${q(outsider)},'b@synthetic.test');
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(owner)},1),(${q(colleague)},1),(${q(outsider)},1);
    INSERT INTO public.feature_grant(user_id,feature,granted_by) VALUES (${q(owner)},'workspaces',${q(owner)}),(${q(colleague)},'workspaces',${q(owner)}),
      (${q(outsider)},'knowledge_reader',${q(owner)});`);
  // One synthetic article (content_item + current revision + grain) per user through the legacy import.
  const article = who => {
    const saved = randomUUID();
    const url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO public.saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'synthetic title',${q('synthetic body text. '.repeat(8))})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM public.saved_urls s WHERE id=${q(saved)}`);
    const imported = JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},1)`));
    assert.equal(imported.ok, true, JSON.stringify(imported));
    const item = sql(`SELECT id FROM public.content_item WHERE saved_url_id=${q(saved)} AND user_id=${q(who)}`);
    const revision = sql(`SELECT current_revision_id FROM public.content_item WHERE id=${q(item)}`);
    assert.ok(item && revision, 'legacy import must create a content_item with a current revision');
    const grain = sql(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES (${q(who)},${q(item)},${q(revision)},1,'claim','synthetic claim') RETURNING id`);
    return { item, revision, grain };
  };
  const A = article(owner), B = article(outsider);

  // ── Before the fence: a user without the grant can create a workspace and assign content to it.
  const openWs = rows(outsider, `INSERT INTO public.workspace(name,owner_id) VALUES ('pre-fence',${q(outsider)}) RETURNING id`)[0];
  assert.ok(openWs, 'reproduces the open path: without the fence the ungranted user creates a workspace');
  as(outsider, `UPDATE public.content_item SET workspace_id=${q(openWs)} WHERE id=${q(B.item)}`);
  assert.equal(sql(`SELECT workspace_id FROM public.content_item WHERE id=${q(B.item)}`), openWs);
  sql(`UPDATE public.content_item SET workspace_id=NULL WHERE id=${q(B.item)}; DELETE FROM public.workspace WHERE id=${q(openWs)};`);

  // ── Apply the fence; re-applying is a no-op.
  sql(file(migration));
  sql(file(migration));
  const policies = () => sql(`SELECT string_agg(tablename||':'||policyname||':'||permissive||':'||cmd, ',' ORDER BY tablename, policyname)
    FROM pg_policies WHERE schemaname='public' AND policyname LIKE 'workspace grant fence%'`);
  assert.equal(policies(), [
    'content_item:workspace grant fence insert:RESTRICTIVE:INSERT', 'content_item:workspace grant fence update:RESTRICTIVE:UPDATE',
    'grain:workspace grant fence insert:RESTRICTIVE:INSERT', 'grain:workspace grant fence update:RESTRICTIVE:UPDATE',
    'workspace:workspace grant fence insert:RESTRICTIVE:INSERT',
    'workspace_member:workspace grant fence insert:RESTRICTIVE:INSERT', 'workspace_member:workspace grant fence update:RESTRICTIVE:UPDATE',
  ].join(','));
  // The helper is reachable only by signed-in users.
  for (const role of ['anon', 'service_role']) {
    assert.equal(sql(`SELECT has_function_privilege(${q(role)}, 'public.workspace_grant_holds(uuid)', 'execute')`), 'f', `${role} must not execute the helper`);
  }
  assert.equal(sql(`SELECT has_function_privilege('authenticated', 'public.workspace_grant_holds(uuid)', 'execute')`), 't');
  assert.equal(sql(`SELECT has_function_privilege('authenticated', 'public.has_feature(uuid,text)', 'execute')`), 'f', 'has_feature stays service-only');

  // ── Owner with the grant: create, join, assign.
  const ws = rows(owner, `INSERT INTO public.workspace(name,owner_id,kind) VALUES ('team',${q(owner)},'org') RETURNING id`)[0];
  assert.ok(ws, 'a granted user creates a workspace');
  as(owner, `INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(ws)},${q(owner)},'admin'),(${q(ws)},${q(colleague)},'writer')`);
  as(owner, `UPDATE public.workspace_member SET role='reader' WHERE workspace_id=${q(ws)} AND user_id=${q(colleague)}`);
  as(owner, `UPDATE public.content_item SET workspace_id=${q(ws)} WHERE id=${q(A.item)}`);
  as(owner, `UPDATE public.grain SET workspace_id=${q(ws)} WHERE id=${q(A.grain)}`);
  as(owner, `INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text,workspace_id) VALUES (${q(owner)},${q(A.item)},${q(A.revision)},2,'claim','granted insert',${q(ws)})`);
  assert.equal(sql(`SELECT count(*) FROM public.grain WHERE workspace_id=${q(ws)}`), '2');
  assert.deepEqual(rows(owner, 'SELECT * FROM public.my_workspace_ids()'), [ws]);
  assert.deepEqual(rows(owner, 'SELECT * FROM public.my_writable_workspace_ids()'), [ws]);
  assert.deepEqual(rows(colleague, 'SELECT * FROM public.my_workspace_ids()'), [ws], 'a granted member sees the workspace');
  assert.deepEqual(rows(colleague, `SELECT id FROM public.content_item WHERE id=${q(A.item)}`), [A.item], 'a granted member reads shared content');

  // ── The ungranted user is refused on every path in.
  refused(outsider, `INSERT INTO public.workspace(name,owner_id) VALUES ('mine',${q(outsider)})`, 'ungranted user creates a workspace');
  refused(outsider, `INSERT INTO public.workspace(name,owner_id,kind) VALUES ('personal',${q(outsider)},'personal')`, 'ungranted user creates a personal workspace');
  refused(owner, `INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(ws)},${q(outsider)},'reader')`, 'the owner adds an ungranted member');
  refused(owner, `UPDATE public.workspace_member SET user_id=${q(outsider)} WHERE workspace_id=${q(ws)} AND user_id=${q(colleague)}`, 'the owner moves a membership to an ungranted user');
  refused(outsider, `UPDATE public.content_item SET workspace_id=${q(ws)} WHERE id=${q(B.item)}`, 'ungranted user assigns workspace_id on content_item');
  refused(outsider, `UPDATE public.grain SET workspace_id=${q(ws)} WHERE id=${q(B.grain)}`, 'ungranted user assigns workspace_id on grain');
  refused(outsider, `INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text,workspace_id) VALUES (${q(outsider)},${q(B.item)},${q(B.revision)},2,'claim','ungranted insert',${q(ws)})`, 'ungranted user inserts a grain into a workspace');
  // Without a workspace the same user keeps writing her own rows.
  as(outsider, `INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES (${q(outsider)},${q(B.item)},${q(B.revision)},3,'claim','own grain')`);
  as(outsider, `UPDATE public.content_item SET workspace_id=NULL WHERE id=${q(B.item)}`);
  assert.equal(sql(`SELECT count(*) FROM public.workspace_member WHERE user_id=${q(outsider)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.content_item WHERE user_id=${q(outsider)} AND workspace_id IS NOT NULL`), '0');
  // The helper answers only about the caller unless the caller holds the grant (no grant oracle for B).
  assert.equal(as(outsider, `SELECT public.workspace_grant_holds(${q(owner)})`), 'f');
  assert.equal(as(outsider, `SELECT public.workspace_grant_holds(${q(outsider)})`), 'f');
  assert.equal(as(owner, `SELECT public.workspace_grant_holds(${q(colleague)})`), 't');
  assert.equal(as(owner, `SELECT public.workspace_grant_holds(${q(outsider)})`), 'f');

  // ── Reads close too: a membership that exists without the grant (seeded by the service) yields nothing.
  sql(`INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(ws)},${q(outsider)},'writer')`);
  assert.deepEqual(rows(outsider, 'SELECT * FROM public.my_workspace_ids()'), [], 'my_workspace_ids() is empty without the grant');
  assert.deepEqual(rows(outsider, 'SELECT * FROM public.my_writable_workspace_ids()'), [], 'my_writable_workspace_ids() is empty without the grant');
  assert.deepEqual(rows(outsider, `SELECT id FROM public.content_item WHERE id=${q(A.item)}`), [], 'no workspace content without the grant');
  assert.deepEqual(rows(outsider, `SELECT id FROM public.grain WHERE workspace_id=${q(ws)}`), [], 'no workspace grains without the grant');
  assert.deepEqual(rows(outsider, `SELECT id FROM public.workspace WHERE id=${q(ws)}`), [], 'the workspace itself is invisible without the grant');
  sql(`DELETE FROM public.workspace_member WHERE user_id=${q(outsider)}`);
  // Revoking the grant closes an existing member's reads at once.
  sql(`DELETE FROM public.feature_grant WHERE user_id=${q(colleague)} AND feature='workspaces'`);
  assert.deepEqual(rows(colleague, 'SELECT * FROM public.my_workspace_ids()'), []);
  assert.deepEqual(rows(colleague, `SELECT id FROM public.content_item WHERE id=${q(A.item)}`), []);
  sql(`INSERT INTO public.feature_grant(user_id,feature,granted_by) VALUES (${q(colleague)},'workspaces',${q(owner)})`);
  // The service role (server routes) is unaffected: it bypasses RLS as before.
  assert.equal(sql(`SET ROLE service_role; SELECT count(*) FROM public.workspace WHERE id=${q(ws)}`), '1');

  // ── Rollback restores the pre-fence behaviour; the fence re-applies cleanly.
  sql(file(rollback));
  sql(file(rollback));
  assert.equal(policies(), '');
  assert.equal(sql(`SELECT to_regprocedure('public.workspace_grant_holds(uuid)') IS NULL`), 't');
  const reopened = rows(outsider, `INSERT INTO public.workspace(name,owner_id) VALUES ('after rollback',${q(outsider)}) RETURNING id`)[0];
  assert.ok(reopened, 'rollback restores the pre-fence workspace policies');
  sql(`INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(ws)},${q(outsider)},'reader')`);
  assert.deepEqual(rows(outsider, 'SELECT * FROM public.my_workspace_ids()').sort(), [ws], 'rollback restores the original helper bodies');
  sql(`DELETE FROM public.workspace_member WHERE user_id=${q(outsider)}; DELETE FROM public.workspace WHERE id=${q(reopened)};`);
  sql(file(migration));
  refused(outsider, `INSERT INTO public.workspace(name,owner_id) VALUES ('again',${q(outsider)})`, 'fence re-applied after rollback');
  console.log('workspace grant fence DB harness: ok');
} finally {
  if (created) call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
}
