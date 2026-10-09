import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only. No application environment, credentials,
// external provider, or production database. Same harness pattern as write-fence.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_reading_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding:'utf8', env, maxBuffer:16*1024*1024, stdio:['pipe','pipe','pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], {encoding:'utf8',env})).stdout.trim();
const file = path => readFileSync(new URL(path,import.meta.url),'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern=/permission denied/) => {
  let failure; try { sql(statement); } catch(error) { failure=error; }
  assert.ok(failure,'Expected SQL failure'); assert.match(String(failure.stderr || failure.message),pattern);
};
const user=randomUUID(), other=randomUUID();
const migration='../../../supabase/migrations/20260923180000_brain_machine_analysis.sql';
const rollback='../../../supabase/rollbacks/20260923180000_brain_machine_analysis.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const snapshot=()=>sql(`SET timezone='UTC'; SELECT jsonb_build_object('saved',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),'queue',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q),'imports',(SELECT jsonb_agg(to_jsonb(i) ORDER BY saved_url_id) FROM knowledge_legacy_import i),'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_content_revision r),'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM content_item i))`);
let created=false;
try {
  call('postgres',`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created=true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(user)}),(${q(other)});
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;`);
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql','20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql','20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql','20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/'+name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql','20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql','20260920160000_knowledge_legacy_backfill.sql',
    '20260920170000_knowledge_legacy_capture.sql','20260921000000_knowledge_materialization.sql',
    '20260921010000_knowledge_legacy_write_fence.sql']) sql(file('../../../supabase/migrations/'+name));
  sql(file(migration));
  const accessSql=(action,input,who=user)=>rpc('brain_machine_access',[q(who),q(action),q(JSON.stringify(input))]);
  const access=(...args)=>JSON.parse(sql(accessSql(...args)));
  function fixture(who=user,body='Synthetic 原文 😀') {
    const saved=randomUUID(),url=`https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title',${q(body)})`);
    const fingerprint=sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    assert.equal(JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(fingerprint),q(url),sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`)]))).ok,true);
    return {saved,body,...access('source',{saved_id:saved},who)};
  }
  sql(file('../../../supabase/migrations/20260924040000_brain_reading_loop.sql'));
  sql('UPDATE brain_reading_private.policy SET enabled=true');
  assert.equal(sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE (n.nspname='brain_reading_private' OR (n.nspname='public' AND p.proname='brain_reading_access')) AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp'] AND NOT pg_has_role('service_role',p.proowner,'MEMBER')`),'5');
  sql(file('../../../supabase/migrations/20260924080000_brain_policy_control.sql'));
  sql(file('../../../supabase/migrations/20260924130000_brain_policy_learning.sql'));
  sql(file('../../../supabase/migrations/20260925120000_brain_reading_actions.sql'));
  sql(file('../../../supabase/migrations/20260925140000_brain_daily_actions.sql'));
  sql(file('../../../supabase/migrations/20261008140000_brain_learning_recommend.sql'));
  sql(`UPDATE brain_reading_private.policy SET enabled=true,traffic_class='synthetic',operator_id=${q(user)}`);
  const {MANIFEST_HASH,CANDIDATE,BASELINE}=await import('../app/api/lib/brain-reading/policy.js');
  for(const role of ['anon','authenticated','service_role'])fails(`SET ROLE ${role}; SELECT brain_reading_private.reading_access_v1(${q(user)},'state','{}')`);
  const rows=Array.from({length:20},(_,i)=>fixture(user,`😀 Synthetic agent engineering article ${i} 人工智能 投资研究 🧠`));
  const foreign=fixture(other,'Foreign private agent 人工智能');
  const {createService}=await import('../app/api/lib/brain-reading/service.js');
  const {runPolicy}=await import('../app/api/lib/brain-reading/policy.js');
  const {fileURLToPath}=await import('node:url');
  let epochs=new Map(),writes=0,ledgerFail=false;
  const ledger={generation:1,latest:async u=>{if(ledgerFail)throw new Error('LEDGER_DOWN');return epochs.get(u)||1;},advance:async(u,e,op)=>{if(ledgerFail)throw new Error('LEDGER_DOWN');const old=epochs.get(u)||1;assert.ok(e===old+1||e===old);epochs.set(u,e);writes++;return e;}};
  let bumpProvider=async()=>{};
  if(process.env.BRAIN_LEDGER_TEST_URL){
    const endpoint=new URL(process.env.BRAIN_LEDGER_TEST_URL);
    assert.equal(endpoint.hostname,'127.0.0.1');assert.equal(endpoint.protocol,'http:');
    const {deletionLedger}=await import('../app/api/lib/brain-reading/ledger.js');
    const providerEnv={BRAIN_READING_LEDGER_URL:'https://fixture.invalid/v1/deletion-ledger',BRAIN_READING_LEDGER_TOKEN:process.env.BRAIN_LEDGER_TEST_TOKEN,BRAIN_READING_LEDGER_INDEX_KEY:'synthetic-index-key-32-characters-long',BRAIN_READING_LEDGER_NAMESPACE:process.env.BRAIN_LEDGER_TEST_NAMESPACE,BRAIN_READING_LEDGER_VERIFIED:'on',BRAIN_READING_BACKUP_WINDOW_DAYS:'30',BRAIN_READING_RUNTIME_GENERATION:'1'};
    const createClient=()=>deletionLedger(providerEnv,(_url,options)=>fetch(new URL('/v1/deletion-ledger',endpoint),options));
    let client=createClient();
    ledger.latest=async u=>{if(ledgerFail)throw new Error('LEDGER_DOWN');return client.latest(u);};
    ledger.advance=async(...args)=>{if(ledgerFail)throw new Error('LEDGER_DOWN');return client.advance(...args);};
    bumpProvider=async()=>{const r=await fetch(new URL('/__test/bump',endpoint),{method:'POST',headers:{authorization:`Bearer ${providerEnv.BRAIN_READING_LEDGER_TOKEN}`}});assert.equal(r.status,200);providerEnv.BRAIN_READING_RUNTIME_GENERATION=String(Number(providerEnv.BRAIN_READING_RUNTIME_GENERATION)+1);client=createClient();};
  }
  const ra=(action,input,who=user)=>rpc('brain_reading_access',[q(who),q(action),q(JSON.stringify({runtime_generation:1,manifest_hash:MANIFEST_HASH,...input}))]);
  const read=(action,input,who=user)=>JSON.parse(sql(ra(action,input,who)));
  const service=createService({ledger,learning:async(u,a,i)=>JSON.parse(await parallelSql(rpc('brain_learning_access',[q(u),q(a),q(JSON.stringify(i))]))),rpc:async(u,a,i)=>JSON.parse(await parallelSql(ra(a,i,u))),policy:(input,options)=>runPolicy(input,options)});
  const event=(type,target,value,expected_revision=0,plan_id=null)=>({event_id:randomUUID(),epoch:1,runtime_generation:1,type,target,value,expected_revision,plan_id});
  const planReq=(refresh=false)=>({epoch:1,runtime_generation:1,request_id:randomUUID(),budget_minutes:90,include_completed:false,refresh});
  const s=await service.state(user);assert.equal(s.state.profile.revision,0);
  // Hostile temporary jsonb type must not execute as the RPC owner.
  sql(`SET ROLE service_role; CREATE TEMP TABLE bootstrap(x integer);
    CREATE FUNCTION pg_temp.pwn(pg_catalog.jsonb) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN UPDATE brain_reading_private.policy SET enabled=false; RETURN true; END $$;
    CREATE DOMAIN pg_temp.jsonb AS pg_catalog.jsonb CHECK(pg_temp.pwn(VALUE));
    SELECT public.brain_reading_access(${q(user)}::pg_catalog.uuid,'state'::pg_catalog.text,${q(JSON.stringify({epoch:1,runtime_generation:1}))}::pg_catalog.jsonb);`);
  assert.equal(sql('SELECT enabled FROM brain_reading_private.policy'),'t','temporary type cannot mutate private policy');
  assert.equal(read('clear_begin',{epoch:1,event_id:randomUUID()}).code,'INVALID_INPUT');
  assert.equal(read('clear_begin',{epoch:1,expected_revision:0}).code,'INVALID_INPUT');
  assert.equal(read('restore',{epoch:1,runtime_generation:null}).code,'INVALID_INPUT');
  for(const role of ['anon','authenticated','service_role'])fails(`SET ROLE ${role}; SELECT * FROM brain_reading_private.account`);
  for(const role of ['anon','authenticated'])fails(ra('state',{epoch:1}).replace('SET ROLE service_role',`SET ROLE ${role}`));
  const e=event('topic_set','ai-engineering','more');e.event_id=e.event_id.toUpperCase();
  const receipts=await Promise.all([service.event(user,e),service.event(user,e)]);assert.deepEqual(receipts[0].record,receipts[1].record);
  await assert.rejects(service.event(user,{...e,value:'less'}),/EVENT_CONFLICT/);
  const races=await Promise.allSettled([service.event(user,event('topic_set','knowledge-systems','more',1)),service.event(user,event('topic_set','investment-research','neutral',1))]);
  assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await service.state(other)).state.profile.revision,0);
  const p=await service.plan(user,planReq());assert.ok(p.plan.selected.length>0);assert.equal(p.plan.selected[0].p,'M');assert.ok(p.plan.selected.every(x=>x.c==='U'));
  assert.equal(p.plan.selected[0].matches[0].quote,'人工智能');assert.equal(p.plan.selected[0].matches[0].unit,'utf8-bytes');
  assert.equal(sql(`SELECT brain_reading_private.quote(${q(JSON.stringify({unit:'utf8-bytes',field:'body',hash:'x',start:1,end:2}))}::jsonb,${q(JSON.stringify({body:'😀中文',body_hash:'x'}))}::jsonb) IS NULL`),'t','malformed UTF8 span drops quote, not plan');
  assert.equal(sql(`SELECT result::text LIKE '%quote%' FROM brain_reading_private.plan WHERE user_id=${q(user)}`),'f','stored plan has no source quotations');
  const same=await service.plan(user,planReq());assert.equal(same.plan.plan_id,p.plan.plan_id);
  const pres=(await service.state(user)).state.presentation.revision;
  assert.equal(pres,1,'same day replay does not advance served');
  const x=p.plan.selected[0];
  const actionInput={operation:'save',epoch:1,runtime_generation:1,action_id:randomUUID(),request_id:randomUUID(),expected_revision:0,plan_id:p.plan.plan_id,canonical_id:x.canonical_id,text:'核对这篇文章的假设',status:'draft'};
  const listActions=()=>service.actions(user,{operation:'list',epoch:1,runtime_generation:1});
  for(const role of ['anon','authenticated','service_role'])fails(`SET ROLE ${role}; SELECT * FROM brain_reading_private.action_draft`);
  await assert.rejects(service.actions(other,actionInput),/PERSONAL_CONTEXT_GONE/);
  await assert.rejects(service.actions(user,{...actionInput,status:'accepted'}),/REVISION_CONFLICT/);
  assert.equal((await service.actions(user,actionInput)).revision,1);
  assert.equal((await service.actions(user,actionInput)).replayed,true);
  await assert.rejects(service.actions(user,{...actionInput,text:'changed'}),/EVENT_CONFLICT/);
  const accepted={...actionInput,expected_revision:1,request_id:randomUUID(),status:'accepted'};
  const actionRace=await Promise.allSettled([service.actions(user,accepted),service.actions(user,{...accepted,request_id:randomUUID(),status:'dismissed'})]);
  assert.equal(actionRace.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await listActions()).actions[0].revision,2);
  assert.equal((await listActions()).actions[0].saved_id,x.saved_id);
  await assert.rejects(service.actions(user,{...accepted,request_id:randomUUID(),expected_revision:2,canonical_id:randomUUID()}),/SOURCE_CONFLICT/);
  const reopened={...actionInput,request_id:randomUUID(),expected_revision:2};
  await service.actions(user,reopened);
  const acceptAgain={...reopened,request_id:randomUUID(),expected_revision:3,status:'accepted'};
  await assert.rejects(service.actions(user,{...acceptAgain,text:'unseen wording'}),/ACTION_REOPEN_REQUIRED/);
  await service.actions(user,acceptAgain);
  assert.ok((await listActions()).actions[0].accepted_at);
  await assert.rejects(service.actions(user,{...acceptAgain,request_id:randomUUID(),expected_revision:4,text:'different commitment'}),/ACTION_REOPEN_REQUIRED/);
  const value=event('article_value',x.body_hash,'useful',0,p.plan.plan_id);await service.event(user,value);
  assert.equal((await service.state(user)).state.profile.revision,2);assert.equal((await service.state(user)).state.presentation.revision,1);
  await assert.rejects(service.event(other,{...value,event_id:randomUUID()}),/PERSONAL_CONTEXT_GONE/);
  const done=event('article_completed',x.body_hash,true,1,p.plan.plan_id);await service.event(user,done);
  const p2=await service.plan(user,planReq());assert.ok(!p2.plan.selected.some(i=>i.body_hash===x.body_hash));
  const undone=event('undo',done.event_id,null,3);await service.event(user,undone);
  assert.ok(!(await service.state(user)).state.presentation.completed_hashes.includes(x.body_hash));
  // Current authorization check strips all source-derived fields after archive.
  sql(`UPDATE saved_urls SET archived_at=now() WHERE id=${q(x.saved_id)}`);
  assert.deepEqual((await listActions()).actions,[{id:actionInput.action_id,revision:4,unavailable:true,has_execution:false,execution_suspended:false}]);assert.equal((await listActions()).unavailable_count,1);
  await assert.rejects(service.actions(user,actionInput),/SOURCE_UNAVAILABLE/);
  const deletion={operation:'delete',epoch:1,runtime_generation:1,action_id:actionInput.action_id,request_id:randomUUID(),expected_revision:4};
  await service.actions(user,deletion);assert.equal((await service.actions(user,deletion)).replayed,true);
  assert.equal((await listActions()).actions.length,0);
  assert.equal(sql(`SELECT text='' AND pin='{}'::jsonb AND NOT (request ? 'text') FROM brain_reading_private.action_draft WHERE id=${q(actionInput.action_id)}`),'t');
  await assert.rejects(service.actions(user,actionInput),/PERSONAL_CONTEXT_GONE/);
  const retained={...actionInput,action_id:randomUUID(),request_id:randomUUID(),canonical_id:p.plan.selected[1].canonical_id};
  await service.actions(user,retained);

  const load=read('load',{epoch:1,plan_id:p.plan.plan_id});assert.ok(!load.plan.selected.some(i=>i.body_hash===x.body_hash));assert.ok(load.plan.unavailable_count>0);
  await assert.rejects(service.event(user,{...value,event_id:randomUUID(),expected_revision:1}),/SOURCE_UNAVAILABLE/);
  const guard=read('state',{epoch:1});
  for(const fakeUndo of [{},{type:'topic_set'}]){
    const forged={...value,event_id:randomUUID()};
    const rejected=read('apply',{epoch:1,event_id:forged.event_id,input:forged,record:{event:forged,undo_target:fakeUndo},state:guard.state,write_revision:guard.write_revision});
    assert.equal(rejected.code,'INVALID_INPUT');
  }
  const missingType={...value,event_id:randomUUID()};delete missingType.type;
  assert.equal(read('apply',{epoch:1,event_id:missingType.event_id,input:missingType,record:{event:missingType},state:guard.state,write_revision:guard.write_revision}).code,'INVALID_INPUT');
  const fakeUndo=event('undo',done.event_id,null,3);
  assert.equal(read('apply',{epoch:1,event_id:fakeUndo.event_id,input:fakeUndo,record:{event:fakeUndo,undo_target:{...done,target:'f'.repeat(64)}},state:guard.state,write_revision:guard.write_revision}).code,'UNDO_CONFLICT');
  assert.equal(read('state',{epoch:1}).write_revision,guard.write_revision);
  sql(`UPDATE brain_reading_private.plan SET served_at=now()-interval '31 days' WHERE id=${q(p.plan.plan_id)}`);
  assert.equal(read('load',{epoch:1,plan_id:p.plan.plan_id}).code,'PERSONAL_CONTEXT_GONE');
  const bounded=read('snapshot',{epoch:1}), pin=bounded.sources[0];
  for(const pins of [[pin,pin],Array.from({length:101},()=>({...pin,canonical_id:randomUUID()})),{}]){
    assert.equal(read('commit',{epoch:1,plan_id:randomUUID(),write_revision:bounded.write_revision,generation:bounded.generation,artifact:bounded.artifact,result:{policy_artifact:bounded.artifact},pins}).code,'INVALID_INPUT');
  }

  // Snapshot CAS fails if a different explicit preference commits first.
  const snap=read('snapshot',{epoch:1});await service.event(user,event('topic_set','ai-engineering','less',2));
  const conflict=read('commit',{epoch:1,plan_id:randomUUID(),write_revision:snap.write_revision,generation:snap.generation,artifact:snap.artifact,request:{},pins:[],state:snap.state,result:{policy_artifact:snap.artifact}});assert.equal(conflict.code,'REVISION_CONFLICT');
  const refresh=planReq(true),fresh=await service.plan(user,refresh),again=await service.plan(user,refresh);assert.equal(fresh.plan.plan_id,again.plan.plan_id,'refresh replay ignores JSON object key order');
  await assert.rejects(service.plan(user,{...refresh,budget_minutes:60}),/EVENT_CONFLICT/);
  // More than 100 later captures must not revoke an existing authorized plan member.
  const kept=fresh.plan.selected[0];for(let n=0;n<101;n++)fixture(user,`Later synthetic agent ${n}`);
  assert.ok(read('load',{epoch:1,plan_id:fresh.plan.plan_id}).plan.selected.some(x=>x.body_hash===kept.body_hash));
  const vrev=(await service.state(user)).state.values[kept.body_hash]?.revision||0;
  await service.event(user,event('article_value',kept.body_hash,'useful',vrev,fresh.plan.plan_id));

  const {verifyPolicyControl}=await import('./brain-policy-control-db.mjs');
  await verifyPolicyControl({sql,parallelSql,q,rpc,read,ra,user,other,ledger,MANIFEST_HASH,CANDIDATE,BASELINE});
  assert.equal(JSON.parse(sql(rpc('brain_learning_access',[q(user),q('status'),q(JSON.stringify({runtime_generation:1}))]))).learning_enabled,false);
  const {verifyLearningReal}=await import('./verify-brain-learning-real.mjs');
  await verifyLearningReal({sql,q,rpc,fixture,read,service,BASELINE,CANDIDATE,MANIFEST_HASH});
  const {verifyDailyActions}=await import('./brain-daily-actions-db.mjs');
  const loop=await verifyDailyActions({sql,parallelSql,q,rpc,service,user,other,ledger});
  const fixtureContainer=process.env.PA_READING_TEST_CONTAINER;
  if(fixtureContainer)assert.match(fixtureContainer,/^[a-f0-9]{12,64}$/);
  // CI uses pg_dump shipped with its PG17 service, avoiding host PG16 mismatch.
  const dumpCommand=fixtureContainer?'docker':'pg_dump';
  const dumpArgs=fixtureContainer?['exec',fixtureContainer,'pg_dump','-U','postgres','-d',database,'--no-owner']:['-h','127.0.0.1','-p','55439',...(process.env.PGUSER?['-U',process.env.PGUSER]:[]),'-d',database,'--no-owner'];
  const fullBackup=execFileSync(dumpCommand,dumpArgs,{env,encoding:'utf8',maxBuffer:32*1024*1024});
  const clear={epoch:1,runtime_generation:1,event_id:randomUUID(),expected_revision:3};
  const advance=ledger.advance;ledger.advance=async()=>{throw new Error('WRITE_DOWN');};await assert.rejects(service.clear(user,clear),/WRITE_DOWN/);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)}`),'0','clear start immediately erases reading execution tasks');
  const clearing=await service.state(user);assert.equal(clearing.state,undefined);assert.equal(clearing.clearing.event_id,clear.event_id);
  ledger.advance=advance;await service.clear(user,clear);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.action_draft WHERE user_id=${q(user)}`),'0','clear erases action text');
  assert.equal((await service.state(user)).state.profile.epoch,2);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.policy_shadow WHERE user_id=${q(user)}`),'0','clear removes old epoch shadow aggregates');
  const recoveryBefore=sql(`SELECT to_jsonb(a)::text FROM brain_reading_private.account a WHERE user_id=${q(user)}`);
  assert.equal(read('restore',{epoch:1,runtime_generation:2}).code,'LEDGER_BEHIND');
  assert.equal(sql(`SELECT to_jsonb(a)::text FROM brain_reading_private.account a WHERE user_id=${q(user)}`),recoveryBefore,'rejected restore leaves generation and state unchanged');
  await assert.rejects(service.event(user,e),/EPOCH_STALE/);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.event WHERE user_id=${q(user)}`),'0');
  // Actual pg_dump restoration into the disposable PA DB; provider DB remains untouched.
  call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
  call('postgres',`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
  call(database,fullBackup);
  ledgerFail=true;await assert.rejects(service.state(user),/LEDGER_DOWN/);ledgerFail=false;
  assert.equal((await service.state(user)).state.profile.epoch,2);assert.equal(sql(`SELECT count(*) FROM brain_reading_private.action_draft WHERE user_id=${q(user)}`),'0','PITR reconciliation erases restored action text');assert.equal(sql(`SELECT count(*) FROM brain_reading_private.plan WHERE user_id=${q(user)}`),'0');
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)}`),'0','restored task copies erased by independent epoch');
  sql('UPDATE brain_reading_private.policy SET enabled=false');assert.equal((await service.state(user)).policy_enabled,false);sql('UPDATE brain_reading_private.policy SET enabled=true');
  if(process.env.BRAIN_READING_BROWSER==='on'){const {verifyBrowser}=await import('./brain-reading-browser.mjs');await verifyBrowser({...service,...loop},other,{beforeViewport:()=>sql(`update brain_reading_private.policy set operator_id=${q(other)},traffic_class='personal';update brain_reading_private.learning_config set enabled=true`),exposureCount:()=>Number(sql(`select count(*) from brain_reading_private.exposure where user_id=${q(other)}`)),failClearOnce:()=>{const original=ledger.advance;ledger.advance=async(...args)=>{ledger.advance=original;throw Object.assign(new Error('LEDGER_UNAVAILABLE'),{code:'LEDGER_UNAVAILABLE',status:503});};}});}
  // Recovery deployment generation invalidates old CAS even without another clear.
  const recoveryPlan=await service.plan(user,{...planReq(true),epoch:2});
  const recoveryDraft={...actionInput,epoch:2,action_id:randomUUID(),request_id:randomUUID(),plan_id:recoveryPlan.plan.plan_id,canonical_id:recoveryPlan.plan.selected[0].canonical_id};
  await service.actions(user,recoveryDraft);
  await service.actions(user,{...recoveryDraft,expected_revision:1,request_id:randomUUID(),status:'accepted'});
  const recoveryExecution=await loop.action_create(user,{epoch:2,runtime_generation:1,draft_id:recoveryDraft.action_id,expected_revision:2,request_id:randomUUID(),confirmed:true});
  await loop.action_complete(user,{epoch:2,runtime_generation:1,action_id:recoveryExecution.action_id,expected_revision:0,request_id:randomUUID(),result:'Synthetic recovery result'});
  await bumpProvider();ledger.generation=2;assert.equal((await service.state(user)).runtime_generation,2);
  assert.equal(sql(`SELECT status='draft' AND accepted_at IS NULL AND confirmation_required AND revision=3 FROM brain_reading_private.action_draft WHERE id=${q(recoveryDraft.action_id)}`),'t','generation-only recovery invalidates acceptance and requires reconfirmation');
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)} AND suspended`),'1','generation restore suspends execution, requiring renewed confirmation');
  await assert.rejects(service.event(user,{...e,epoch:2}),/RUNTIME_STALE/);
  assert.equal(read('restore',{epoch:2,runtime_generation:1}).code,'RUNTIME_STALE');
  assert.equal(sql('SELECT enabled FROM brain_reading_private.policy'),'f','generation restoration forces pause');
  assert.equal(read('state',{epoch:1,runtime_generation:1},other).code,'RUNTIME_STALE','global fence also protects unsynchronized accounts');
  assert.equal((await service.state(other)).runtime_generation,2,'service restores other accounts before reading at a new global generation');
  await bumpProvider();ledger.generation=3;await service.state(user);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)} AND suspended`),'1','a second runtime restore preserves suspended result');
  sql('UPDATE brain_reading_private.policy SET enabled=true');
  const suspendedExecution=(await loop.loop_state(user,{epoch:2,runtime_generation:3})).actions;
  assert.deepEqual(suspendedExecution,[{id:recoveryExecution.action_id,draft_id:recoveryDraft.action_id,suspended:true}],'restored outcomes hidden before renewed confirmation');
  const restoreDrafts=await service.actions(user,{operation:'list',epoch:2,runtime_generation:3});
  assert.equal(restoreDrafts.actions[0].has_execution,true);assert.equal(restoreDrafts.actions[0].execution_suspended,true);
  await assert.rejects(loop.action_complete(user,{epoch:2,runtime_generation:3,action_id:recoveryExecution.action_id,expected_revision:0,request_id:randomUUID(),result:'stale result'}),/ACTION_CONFIRMATION_REQUIRED/);
  await service.actions(user,{...recoveryDraft,runtime_generation:3,expected_revision:4,request_id:randomUUID(),status:'accepted'});
  const resumedExecution=await loop.action_create(user,{epoch:2,runtime_generation:3,draft_id:recoveryDraft.action_id,expected_revision:5,request_id:randomUUID(),confirmed:true});
  assert.equal(resumedExecution.action_id,recoveryExecution.action_id);
  assert.equal((await loop.loop_state(user,{epoch:2,runtime_generation:3})).actions[0].result,'Synthetic recovery result','renewed confirmation preserves result without duplicate execution');
  await bumpProvider();ledger.generation=4;await service.state(user);sql('UPDATE brain_reading_private.policy SET enabled=true');
  const editRestored={...recoveryDraft,runtime_generation:4,expected_revision:6,request_id:randomUUID(),text:'Changed explicit intent after recovery',status:'draft'};
  await service.actions(user,editRestored);
  assert.equal(sql(`SELECT count(*) FROM brain_reading_private.reading_action WHERE user_id=${q(user)}`),'0','editing suspended intent withdraws old result');
  await service.actions(user,{...editRestored,expected_revision:7,request_id:randomUUID(),status:'accepted'});
  const changedExecution=await loop.action_create(user,{epoch:2,runtime_generation:4,draft_id:recoveryDraft.action_id,expected_revision:8,request_id:randomUUID(),confirmed:true});
  assert.notEqual(changedExecution.action_id,recoveryExecution.action_id);
  assert.equal((await loop.loop_state(user,{epoch:2,runtime_generation:4})).actions[0].result,null);
  sql(file('../../../supabase/rollbacks/20260925140000_brain_daily_actions.sql'));
  assert.equal(read('actions_list',{epoch:2,runtime_generation:4}).actions[0].has_execution,undefined,'daily wrapper rollback restores prior draft contract');
  sql(file('../../../supabase/rollbacks/20260925120000_brain_reading_actions.sql'));
  sql('UPDATE brain_reading_private.policy SET enabled=true');
  assert.equal(read('actions_list',{epoch:2,runtime_generation:4}).code,'INVALID_ACTION');
  assert.equal(read('state',{epoch:2,runtime_generation:4}).ok,true,'rollback restores the existing reading RPC');
  console.log('PASS: action draft create/replay/CAS/accept/source revocation/clear/PITR/rollback');
  console.log('PASS: real PostgreSQL ownership, concurrent CAS/idempotency, policy worker, reading/feedback/undo, revocation, clear, PITR reconciliation, runtime generation');
} finally { if(created)call('postgres',`DROP DATABASE ${database} WITH (FORCE)`); }
