import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Creates and destroys its own DB only. No URL, production host or existing DB.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1')
  || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const db = `pa_source_budget_test_${randomUUID().replaceAll('-', '')}`;
const args = database => ['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','55439',
  ...(process.env.PGUSER ? ['-U',process.env.PGUSER] : []),'-d',database];
const call = (database,input) => execFileSync('psql',args(database),{input,encoding:'utf8',env,stdio:['pipe','pipe','pipe']}).trim();
const sql = input => call(db,input);
const parallel = async input => (await promisify(execFile)('psql',[...args(db),'-c',input],{encoding:'utf8',env})).stdout.trim();
const file = path => readFileSync(new URL(path,import.meta.url),'utf8');
const q = value => value == null ? 'NULL' : `'${String(value).replaceAll("'","''")}'`;
const rpc = (name,values) => `SET ROLE service_role; SELECT public.knowledge_source_${name}(${values.map(q).join(',')})`;
const run = (name,values) => JSON.parse(sql(rpc(name,values)));
function fails(statement,expected) {
  let error; try {sql(statement);} catch(caught) {error=caught;}
  assert.ok(error,'SQL unexpectedly succeeded');assert.match(String(error.stderr || error.message),expected);
}
const users=[randomUUID(),randomUUID()];
const current = user => run('policies_current',[user]);
const policy = (user,source='wechat') => current(user).policies.find(p=>p.source===source);
const update = (user,source='wechat',patch={}) => {
  const p={...policy(user,source),enabled:true,ocr_allowed:true,asr_allowed:true,provider:'operator-test',monthly_cap_fen:100,...patch};
  return run('policy_update',[user,source,p.version,p.enabled,p.ocr_allowed,p.asr_allowed,p.provider,p.monthly_cap_fen]);
};
const reserveSql = (user,id,source='wechat',amount=60,provider='operator-test',operation='ocr') => rpc('budget_reserve',[user,id,source,provider,operation,amount]);
const reserve = (...args) => JSON.parse(sql(reserveSql(...args)));
const start = (user,id) => run('budget_start',[user,id]);
const release = (user,id,evidence=null) => run('budget_release',[user,id,evidence]);
const settle = (user,id,actual,evidence='invoice:fixture',outcome=actual ? 'charged' : 'no_charge') => run('budget_settle',[user,id,actual,outcome,evidence]);
const migration='../../../supabase/migrations/20260919080000_knowledge_source_budgets.sql';
const rollback='../../../supabase/rollbacks/20260919080000_knowledge_source_budgets.sql';
let created=false;
try {
  assert.equal(Math.floor(Number(call('postgres','SHOW server_version_num'))/10000),17,'PostgreSQL 17 required');
  call('postgres',`CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8'`);created=true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES('${users[0]}'),('${users[1]}');`);
  sql(file(migration));sql(file(migration));sql(file(rollback));sql(file(migration));
  for(const user of users) {
    const c=current(user);assert.equal(c.policies.length,3);assert.match(c.reset_at,/T00:00:00Z$/);
    for(const p of c.policies) assert.deepEqual(p,{source:p.source,version:0,enabled:false,ocr_allowed:false,asr_allowed:false,provider:null,monthly_cap_fen:null,frozen:false,spent_fen:0,held_fen:0});
    fails(reserveSql(user,randomUUID()),/POLICY_DISABLED/);
  }
  assert.equal(sql('SELECT count(*) FROM public.knowledge_source_reservation'),'0');
  fails(rpc('policy_update',[users[0],'wechat',0,true,true,false,null,100]),/INVALID_POLICY/);
  for(const cap of [-1,0,10001]) fails(rpc('policy_update',[users[0],'wechat',0,true,true,false,'operator-test',cap]),/INVALID_POLICY/);
  assert.equal(sql('SELECT count(*) FROM public.knowledge_source_policy'),'0');
  for(const amount of [0,-1,10001]) fails(reserveSql(users[0],randomUUID(),'wechat',amount),/INVALID_BUDGET/);
  assert.equal(sql('SELECT count(*) FROM public.knowledge_source_reservation'),'0');
  const signatures=JSON.parse(sql(`SELECT jsonb_agg(oid::regprocedure::text) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'knowledge_source_%'`));
  for(const role of ['anon','authenticated']) {
    for(const signature of signatures) assert.equal(sql(`SELECT has_function_privilege('${role}',${q(signature)},'EXECUTE')`),'f');
    fails(`SET ROLE ${role}; SELECT public.knowledge_source_budget_start('${users[0]}','${randomUUID()}')`,/permission denied/);
  }
  for(const role of ['anon','authenticated','service_role']) for(const table of ['policy','month','reservation']) {
    for(const privilege of ['INSERT','UPDATE','DELETE','TRUNCATE']) assert.equal(sql(`SELECT has_table_privilege('${role}','public.knowledge_source_${table}','${privilege}')`),'f');
  }
  update(users[0]);update(users[0],'xiaohongshu');update(users[1]);
  // Optimistic policy writes serialize. No last-write-wins overwrite.
  const version=policy(users[0]).version;
  const writes=await Promise.allSettled(Array.from({length:8},()=>parallel(rpc('policy_update',[users[0],'wechat',version,true,true,true,'operator-test',100]))));
  assert.equal(writes.filter(r=>r.status==='fulfilled').length,1);
  for(const r of writes.filter(r=>r.status==='rejected'))assert.match(String(r.reason.stderr),/VERSION_CONFLICT/);
  // Ten simultaneous requests compete for 100 fen; exactly one 60-fen hold.
  const ids=Array.from({length:10},()=>randomUUID());
  const reservations=await Promise.allSettled(ids.map(id=>parallel(reserveSql(users[0],id))));
  assert.equal(reservations.filter(r=>r.status==='fulfilled').length,1);
  for(const r of reservations.filter(r=>r.status==='rejected'))assert.match(String(r.reason.stderr),/CAP_EXCEEDED/);
  const winner=ids[reservations.findIndex(r=>r.status==='fulfilled')];assert.equal(policy(users[0]).held_fen,60);
  const retries=await Promise.all(Array.from({length:8},()=>parallel(reserveSql(users[0],winner))));
  assert.ok(retries.every(r=>JSON.parse(r).id===winner));assert.equal(policy(users[0]).held_fen,60);
  for(const args of [['wechat',61,'operator-test','ocr'],['xiaohongshu',60,'operator-test','ocr'],['wechat',60,'different','ocr'],['wechat',60,'operator-test','asr']]) fails(reserveSql(users[0],winner,...args),/IDEMPOTENCY_CONFLICT/);
  // Identical UUID independently scoped to the second principal.
  reserve(users[1],winner);assert.equal(policy(users[1]).held_fen,60);
  const separate=randomUUID();reserve(users[0],separate,'xiaohongshu',100);assert.equal(policy(users[0],'xiaohongshu').held_fen,100);
  release(users[0],separate);release(users[1],winner);release(users[0],winner);
  const exact=randomUUID();reserve(users[0],exact,'wechat',100);
  fails(reserveSql(users[0],randomUUID(),'wechat',1),/CAP_EXCEEDED/);release(users[0],exact);
  // Retry release is idempotent; cancelled UUID cannot resurrect or start.
  release(users[0],exact);assert.equal(reserve(users[0],exact,'wechat',100).state,'released');
  fails(rpc('budget_start',[users[0],exact]),/ALREADY_TERMINAL/);
  const revoked=randomUUID();reserve(users[0],revoked);update(users[0],'wechat',{enabled:false});
  assert.equal(policy(users[0]).held_fen,60);
  fails(rpc('budget_start',[users[0],revoked]),/POLICY_DISABLED/);release(users[0],revoked);
  update(users[0]);const changed=randomUUID();reserve(users[0],changed);
  update(users[0],'wechat',{provider:'new-provider'});fails(rpc('budget_start',[users[0],changed]),/PROVIDER_MISMATCH/);release(users[0],changed);
  update(users[0],'wechat',{ocr_allowed:false});fails(reserveSql(users[0],randomUUID()),/POLICY_DISABLED/);
  update(users[0]);
  const permissionRevoked=randomUUID();reserve(users[0],permissionRevoked);
  update(users[0],'wechat',{ocr_allowed:false});fails(rpc('budget_start',[users[0],permissionRevoked]),/POLICY_DISABLED/);
  release(users[0],permissionRevoked);update(users[0]);
  const lowered=randomUUID();reserve(users[0],lowered);
  update(users[0],'wechat',{monthly_cap_fen:50});assert.equal(policy(users[0]).held_fen,60);
  fails(rpc('budget_start',[users[0],lowered]),/CAP_EXCEEDED/);release(users[0],lowered);update(users[0]);
  const unknown=randomUUID();reserve(users[0],unknown);
  const starts=await Promise.allSettled(Array.from({length:6},()=>parallel(rpc('budget_start',[users[0],unknown]))));
  assert.equal(starts.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(JSON.parse(starts.find(r=>r.status==='fulfilled').value).call_authorized,true);
  for(const r of starts.filter(r=>r.status==='rejected'))assert.match(String(r.reason.stderr),/START_ALREADY_RECORDED/);
  fails(rpc('budget_release',[users[0],unknown,null]),/TERMINAL_EVIDENCE_REQUIRED/);
  fails(rpc('budget_settle',[users[0],unknown,0,'unknown','timeout']),/INVALID_BUDGET/);
  fails(rpc('budget_settle',[users[0],unknown,0,'no_charge','']),/INVALID_BUDGET/);
  fails(rpc('budget_settle',[users[0],unknown,1000000001,'charged','invoice:too-large']),/INVALID_BUDGET/);
  fails(rpc('budget_settle',[users[0],unknown,1,'charged','x'.repeat(161)]),/INVALID_BUDGET/);
  assert.equal(policy(users[0]).held_fen,60);assert.equal(policy(users[0]).spent_fen,0);
  update(users[0],'wechat',{enabled:false});settle(users[0],unknown,40);
  assert.equal(policy(users[0]).held_fen,0);assert.equal(policy(users[0]).spent_fen,40);
  const receipt=settle(users[0],unknown,40);assert.equal(receipt.actual_fen,40);
  fails(rpc('budget_settle',[users[0],unknown,41,'charged','invoice:fixture']),/SETTLEMENT_CONFLICT/);
  fails(rpc('budget_settle',[users[0],unknown,40,'charged','invoice:changed']),/SETTLEMENT_CONFLICT/);
  fails(rpc('budget_release',[users[0],unknown,'no-charge:fake']),/ALREADY_TERMINAL/);
  update(users[0]);assert.equal(policy(users[0]).spent_fen,40);
  const noCharge=randomUUID();reserve(users[0],noCharge,'wechat',10);start(users[0],noCharge);
  release(users[0],noCharge,'terminal:no-charge');release(users[0],noCharge,'terminal:no-charge');
  fails(rpc('budget_release',[users[0],noCharge,'changed']),/SETTLEMENT_CONFLICT/);
  const overrun=randomUUID();reserve(users[0],overrun,'wechat',60);start(users[0],overrun);settle(users[0],overrun,80,'invoice:overrun');
  assert.equal(policy(users[0]).spent_fen,120);assert.equal(policy(users[0]).frozen,true);
  update(users[0],'wechat',{monthly_cap_fen:10000});fails(reserveSql(users[0],randomUUID()),/BUDGET_FROZEN/);
  // Exercise rollover with persisted previous-month rows. Only the disposable
  // DB fixture owner ages records; production RPCs expose no caller clock/month.
  const old=randomUUID(),expired=randomUUID();reserve(users[1],old,'wechat',30);start(users[1],old);reserve(users[1],expired,'wechat',10);
  const month=current(users[1]).month;
  const previous=sql(`SELECT (${q(month)}::date-interval '1 month')::date`);
  sql(`INSERT INTO public.knowledge_source_month(user_id,source,month,spent_fen,held_fen)
    SELECT user_id,source,${q(previous)}::date,spent_fen,held_fen FROM public.knowledge_source_month WHERE user_id='${users[1]}' AND source='wechat' AND month=${q(month)};
    UPDATE public.knowledge_source_reservation SET month=${q(previous)} WHERE user_id='${users[1]}' AND source='wechat';
    DELETE FROM public.knowledge_source_month WHERE user_id='${users[1]}' AND source='wechat' AND month=${q(month)};`);
  fails(rpc('budget_start',[users[1],expired]),/MONTH_EXPIRED/);release(users[1],expired);
  const next=randomUUID();reserve(users[1],next,'wechat',100);settle(users[1],old,20,'invoice:old-month');
  assert.equal(policy(users[1]).held_fen,100);assert.equal(policy(users[1]).spent_fen,0);
  const oldUsage=JSON.parse(sql(`SELECT row_to_json(u) FROM public.knowledge_source_month u WHERE user_id='${users[1]}' AND source='wechat' AND month=${q(previous)}`));
  assert.equal(oldUsage.spent_fen,20);assert.equal(oldUsage.held_fen,0);
  assert.equal(reserve(users[1],old,'wechat',30).month,previous);
  release(users[1],next);
  // Authenticated reads cannot see another user's policy/usage or any evidence.
  for(const user of users) {
    for(const table of ['policy','month']) {
      assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='${user}'; SELECT count(*) FROM public.knowledge_source_${table} WHERE user_id<>'${user}'`),'0');
      assert.ok(Number(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='${user}'; SELECT count(*) FROM public.knowledge_source_${table}`))>0);
    }
    fails(`SET ROLE authenticated; SELECT * FROM public.knowledge_source_reservation`,/permission denied/);
  }
  fails(file(rollback),/nonempty/);
  assert.equal(JSON.parse(sql(`SET timezone='Pacific/Honolulu'; ${rpc('policies_current',[users[1]])}`)).month,month);
  console.log(JSON.stringify({passed:true,postgres:17,database:'disposable-local',checks:['default OFF / missing provider','service-only writes and own-row RLS','optimistic policy concurrency','ten concurrent reservations / hard exact cap','frozen UUID semantics / cross-user isolation','revocation and provider change before start','one-shot concurrent start / unknown hold','terminal evidence / immutable settlement after opt-out','overrun recorded and frozen','UTC next-month allocation and old-month settlement','safe rollback refusal']}));
} catch(error) {
  if(!created) console.error('LOCAL_POSTGRES_UNAVAILABLE: real PG17 validation did not run; parent must run this harness on 127.0.0.1:55439.');
  throw error;
} finally {
  if(created)call('postgres',`DROP DATABASE ${db} WITH (FORCE)`);
}
