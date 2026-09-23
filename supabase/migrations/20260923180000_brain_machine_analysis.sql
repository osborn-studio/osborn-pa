-- Additive unreviewed machine artifacts. No writes to originals or legacy queues.
begin;
set local lock_timeout='5s';
create schema brain_machine_private;
revoke all on schema brain_machine_private from public,anon,authenticated,service_role;
create table brain_machine_private.job (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
 saved_id uuid not null, pins jsonb not null, model text not null check(model in ('deepseek-flash','deepseek-v4-pro')),
 recipe text not null default 'pa-brain-machine/1' check(recipe='pa-brain-machine/1'),
 authorized_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
 revoked_at timestamptz, claimed_at timestamptz,
 state text not null default 'pending' check(state in ('pending','claimed','published','held','revoked','failed')),
 error_code text check(error_code in ('invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable'))
);
create unique index brain_machine_active_job on brain_machine_private.job(user_id,pins,model,recipe) where state in ('pending','claimed','published');
create table brain_machine_private.authorization_request (
 user_id uuid not null references auth.users(id), request_id uuid not null, job_id uuid not null references brain_machine_private.job(id), input jsonb not null,
 primary key(user_id,request_id)
);
-- A request is bound permanently once work exists; empty polling reuses its ID without growth.
create table brain_machine_private.claim (
 user_id uuid not null references auth.users(id), request_id uuid not null, job_id uuid references brain_machine_private.job(id),
 primary key(user_id,request_id), unique(job_id)
);
create table brain_machine_private.result (
 job_id uuid primary key references brain_machine_private.job(id), payload jsonb not null,
 digest text not null check(digest ~ '^[a-f0-9]{64}$'), receipt_id uuid not null unique default gen_random_uuid(),
 created_at timestamptz not null default clock_timestamp(), check(octet_length(payload::text)<=1100000)
);
create table brain_machine_private.execution (
 job_id uuid primary key references brain_machine_private.job(id), execution_id uuid not null unique,
 started_at timestamptz not null default clock_timestamp()
);
create table brain_machine_private.feedback (
 event_id uuid primary key, user_id uuid not null references auth.users(id), job_id uuid not null references brain_machine_private.job(id),
 revision bigint not null check(revision>0), value text not null check(value in ('useful','not_useful','needs_correction')),
 created_at timestamptz not null default clock_timestamp(), unique(job_id,revision)
);
create table brain_machine_private.feedback_receipt (
 event_id uuid primary key references brain_machine_private.feedback(event_id), receipt_id uuid not null unique,
 created_at timestamptz not null default clock_timestamp()
);
create function brain_machine_private.immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'BRAIN_IMMUTABLE'; end $$;
create trigger immutable_result before update or delete on brain_machine_private.result for each row execute function brain_machine_private.immutable();
create trigger immutable_feedback before update or delete on brain_machine_private.feedback for each row execute function brain_machine_private.immutable();
create trigger immutable_receipt before update or delete on brain_machine_private.feedback_receipt for each row execute function brain_machine_private.immutable();
create trigger immutable_authorization before update or delete on brain_machine_private.authorization_request for each row execute function brain_machine_private.immutable();
create trigger immutable_claim before update or delete on brain_machine_private.claim for each row execute function brain_machine_private.immutable();
create trigger immutable_execution before update or delete on brain_machine_private.execution for each row execute function brain_machine_private.immutable();
create or replace function brain_machine_private.compact(value text) returns text
language sql immutable set search_path=pg_catalog as $$
 select regexp_replace(value collate "C",U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]','','g')
$$;

-- PR37 mapping: a new capture needs no import row; any optional mapping must agree.
-- Every path uses account -> saved row -> live item locks. Status/title are not pins.
create or replace function brain_machine_private.source(p_user uuid,p_saved uuid)
returns jsonb language plpgsql set search_path=pg_catalog set timezone='UTC' as $$
declare epoch bigint; s public.saved_urls; i public.content_item; r public.knowledge_content_revision;
 mapped uuid; imported uuid; n bigint;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'BRAIN_READ_COMMITTED_REQUIRED'; end if;
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 select * into s from public.saved_urls where user_id=p_user and id=p_saved for update;
 if not found then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 if epoch is null then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 select count(*),min(id::text)::uuid into n,mapped from public.content_item where user_id=p_user and saved_url_id=p_saved and removed_at is null;
 if n=0 then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 if n<>1 then return jsonb_build_object('ok',false,'code','BRAIN_MAPPING_CONFLICT'); end if;
 select item_id into imported from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved;
 if found and imported is distinct from mapped then return jsonb_build_object('ok',false,'code','BRAIN_MAPPING_CONFLICT'); end if;
 select * into i from public.content_item where user_id=p_user and id=mapped and saved_url_id=p_saved and removed_at is null for update;
 if not found then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_CONFLICT'); end if;
 if i.identity_state is distinct from 'resolved' then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_CONFLICT'); end if;
 if imported is not null and (s.content is null or brain_machine_private.compact(s.content)='') then return jsonb_build_object('ok',false,'code','BRAIN_NO_BODY'); end if;
 select * into r from public.knowledge_content_revision where user_id=p_user and item_id=i.id and id=i.current_revision_id;
 if not found then return jsonb_build_object('ok',false,'code','BRAIN_NO_BODY'); end if;
 -- Imported originals retain a legacy evidence check. New captures deliberately
 -- project a placeholder to saved_urls; canonical revision remains authoritative.
 if (imported is not null and r.body_text is distinct from s.content) or r.body_hash is distinct from encode(sha256(convert_to(r.body_text,'UTF8')),'hex') then
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_CONFLICT'); end if;
 if r.body_text is null or brain_machine_private.compact(r.body_text)='' then return jsonb_build_object('ok',false,'code','BRAIN_NO_BODY'); end if;
 if octet_length(r.body_text)>262144 then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_TOO_LARGE'); end if;
 return jsonb_build_object('ok',true,'body',r.body_text,'pins',jsonb_build_object('saved_id',s.id,'workspace_id',to_jsonb(i)->'workspace_id','item_id',i.id,'revision_id',r.id,'body_hash',r.body_hash,'capture_epoch',epoch));
end $$;


-- Exact byte span validation; splitting a UTF-8 code point also fails comparison.
create function brain_machine_private.quote_ok(v jsonb,body text) returns boolean
language plpgsql immutable set search_path=pg_catalog as $$
declare a integer; b integer;
begin
 if jsonb_typeof(v->'byte_start') is distinct from 'number' or jsonb_typeof(v->'byte_end') is distinct from 'number'
  or (v->>'byte_start') !~ '^[0-9]+$' or (v->>'byte_end') !~ '^[0-9]+$'
  or jsonb_typeof(v->'quote') is distinct from 'string' or length(v->>'quote') not between 1 and 16384 then return false; end if;
 a:=(v->>'byte_start')::integer; b:=(v->>'byte_end')::integer;
 return a>=0 and b>a and b<=octet_length(body) and substring(convert_to(body,'UTF8') from a+1 for b-a)=convert_to(v->>'quote','UTF8');
exception when others then return false;
end $$;
create function brain_machine_private.valid_result(v jsonb,j brain_machine_private.job,body text) returns boolean
language plpgsql volatile set search_path=pg_catalog as $$
declare d jsonb; c jsonb; n integer:=0; names text[]:=array['relevance','verifiability','novelty','freshness','explanatory_depth','actionability','corroboration','attention_return'];
begin
 if jsonb_typeof(v) is distinct from 'object' or octet_length(v::text)>1100000 or
  (select array_agg(k order by k) from jsonb_object_keys(v) k) is distinct from
  (select array_agg(k order by k) from unnest(array['protocol','job_id','pins','provider','model','producer_commit','generated_at','review_status','semantic_support','source_completeness','cost_usd','cost_basis','receipt_hashes','summary','topics','next_actions','conclusion','dimensions','claims']) k) then return false; end if;
 if v->>'protocol' is distinct from j.recipe or v->>'job_id' is distinct from j.id::text or v->'pins' is distinct from j.pins
  or v->>'provider' is distinct from 'deepseek-api' or v->>'model' is distinct from j.model
  or coalesce(v->>'producer_commit','') !~ '^[a-f0-9]{40}$' or v->>'review_status' is distinct from 'unreviewed'
  or v->>'semantic_support' is distinct from 'unchecked' or coalesce(v->>'source_completeness','') not in ('unknown','partial')
  or v->'cost_usd' is distinct from 'null'::jsonb or v->>'cost_basis' is distinct from 'unknown'
  or coalesce(v->>'conclusion','') not in ('read','defer','investigate','unknown') then return false; end if;
 if coalesce(v->>'generated_at','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$'
  or (v->>'generated_at')::timestamptz>clock_timestamp()+interval '5 minutes' then return false; end if;
 if jsonb_typeof(v->'receipt_hashes') is distinct from 'object' or (select count(*) from jsonb_object_keys(v->'receipt_hashes'))<>2
  or coalesce(v#>>'{receipt_hashes,score}','') !~ '^[a-f0-9]{64}$' or coalesce(v#>>'{receipt_hashes,curate}','') !~ '^[a-f0-9]{64}$' then return false; end if;
 if jsonb_typeof(v->'summary') is distinct from 'string' or length(brain_machine_private.compact(v->>'summary'))=0 or length(v->>'summary')>16384 then return false; end if;
 foreach c in array array[v->'topics',v->'next_actions'] loop
  if jsonb_typeof(c) is distinct from 'array' or jsonb_array_length(c)>32 or exists(select 1 from jsonb_array_elements(c) x where jsonb_typeof(x)<>'string' or length(brain_machine_private.compact(x#>>'{}'))=0 or length(x#>>'{}')>2048) then return false; end if;
 end loop;
 if exists(select 1 from jsonb_array_elements(v->'topics') x where length(x#>>'{}')>128) then return false; end if;
 if jsonb_typeof(v->'dimensions') is distinct from 'array' or jsonb_array_length(v->'dimensions')<>8 then return false; end if;
 for d in select * from jsonb_array_elements(v->'dimensions') loop
  n:=n+1;
  if jsonb_typeof(d)<>'object' or (select count(*) from jsonb_object_keys(d))<>4 or d->>'id' is distinct from names[n]
   or d->'value' is null or d->'value' not in ('0'::jsonb,'1'::jsonb,'2'::jsonb,'3'::jsonb,'null'::jsonb)
   or jsonb_typeof(d->'reason') is distinct from 'string' or length(brain_machine_private.compact(d->>'reason'))=0 or length(d->>'reason')>4096 then return false; end if;
  c:=d->'evidence';
  if jsonb_typeof(c) is distinct from 'object' then return false; end if;
  if c->>'kind'='source' then
   if (select count(*) from jsonb_object_keys(c))<>4 or not brain_machine_private.quote_ok(c,body) then return false; end if;
  elsif c->>'kind'='metadata' then
   if (select count(*) from jsonb_object_keys(c))<>2 or jsonb_typeof(c->'basis') is distinct from 'string' or length(brain_machine_private.compact(c->>'basis'))=0 or length(c->>'basis')>8192 then return false; end if;
  else return false; end if;
 end loop;
 if jsonb_typeof(v->'claims') is distinct from 'array' or jsonb_array_length(v->'claims')>128 then return false; end if;
 for c in select * from jsonb_array_elements(v->'claims') loop
  if jsonb_typeof(c)<>'object' or (select count(*) from jsonb_object_keys(c))<>5 or jsonb_typeof(c->'text') is distinct from 'string'
   or length(brain_machine_private.compact(c->>'text'))=0 or length(c->>'text')>4096 or coalesce(c->>'epistemic_type','') not in ('source_claim','interpretation','implication')
   or not brain_machine_private.quote_ok(c,body) then return false; end if;
 end loop;
 return true;
exception when others then return false;
end $$;

-- One MVCC snapshot, no row locks, expiry sweep or analysis size gate for reading.
create function brain_machine_private.reader_source(p_user uuid,p_saved uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
 with saved as (select * from public.saved_urls where user_id=p_user and id=p_saved),
 candidates as (select * from public.content_item where user_id=p_user and saved_url_id=p_saved and removed_at is null),
 selected as (select * from candidates where (select count(*) from candidates)=1),
 source as (
 select s.id as saved_id,s.content as legacy_body,i.id as item_id,i.identity_state,to_jsonb(i)->'workspace_id' as workspace_id,
  r.id as revision_id,r.body_text,r.body_hash,a.capture_epoch,l.item_id as imported_item
 from saved s left join selected i on true
 left join public.knowledge_content_revision r on r.user_id=p_user and r.item_id=i.id and r.id=i.current_revision_id
 left join public.knowledge_capture_account a on a.user_id=p_user
 left join public.knowledge_legacy_import l on l.user_id=p_user and l.saved_url_id=s.id
 ), checked as (
 select *, item_id is not null and revision_id is not null and capture_epoch is not null
  and body_hash=encode(sha256(convert_to(body_text,'UTF8')),'hex')
  and (imported_item is null or (imported_item=item_id and body_text is not distinct from legacy_body)) as bound
 from source)
 select coalesce((select jsonb_build_object('ok',true,
  'body',case when bound then body_text when imported_item is not null then legacy_body else null end,
  'content_status',case when bound then 'canonical' when imported_item is not null then 'legacy_unverified' else 'canonical_unavailable' end,
  'eligible',coalesce(bound and identity_state='resolved' and octet_length(body_text)<=262144 and brain_machine_private.compact(body_text)<>'',false),
  'pins',case when bound then jsonb_build_object('saved_id',saved_id,'item_id',item_id,'revision_id',revision_id,'body_hash',body_hash,'capture_epoch',capture_epoch,'workspace_id',workspace_id) else null end
 ) from checked),jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'))
$$;

create function public.brain_machine_access(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' set lock_timeout='2s' as $$
declare auth_request brain_machine_private.authorization_request; s jsonb; j brain_machine_private.job; r brain_machine_private.result; f brain_machine_private.feedback;
 v_request_id uuid; v_job_id uuid; epoch bigint; v_revision bigint; ev uuid; result jsonb; existing_receipt uuid;
begin
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or p_action is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'BRAIN_READ_COMMITTED_REQUIRED'; end if;
 if p_action='reader_source' then return brain_machine_private.reader_source(p_user,(p_input->>'saved_id')::uuid); end if;
 -- Owner serialization avoids cross-action lock inversion and makes claim replay deterministic.
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 if epoch is null then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 -- Expired unclaimed work cannot block the next eligible claim. No provider retry.
 update brain_machine_private.job set state='held' where user_id=p_user and state='pending' and expires_at<=clock_timestamp();
 if p_action in ('source','enqueue','load') then
  s:=brain_machine_private.source(p_user,(p_input->>'saved_id')::uuid);
  if not (s->>'ok')::boolean then return s; end if;
  if p_action='source' then return s-'body'; end if;
  if p_action='enqueue' then
   if p_input->'pins' is distinct from s->'pins' or p_input->'authorize_external_processing' is distinct from 'true'::jsonb
    or (p_input->>'authorization_id')::uuid is null or coalesce(p_input->>'model','') not in ('deepseek-flash','deepseek-v4-pro') then return jsonb_build_object('ok',false,'code','BRAIN_AUTHORIZATION_REQUIRED'); end if;
   select * into auth_request from brain_machine_private.authorization_request where user_id=p_user and request_id=(p_input->>'authorization_id')::uuid;
   if found then
    if auth_request.input is distinct from p_input then return jsonb_build_object('ok',false,'code','BRAIN_AUTHORIZATION_CONFLICT'); end if;
    select * into j from brain_machine_private.job where id=auth_request.job_id;
   else
    insert into brain_machine_private.job(user_id,saved_id,pins,model,expires_at) values(p_user,(p_input->>'saved_id')::uuid,s->'pins',p_input->>'model',clock_timestamp()+interval '7 days')
     on conflict(user_id,pins,model,recipe) where state in ('pending','claimed','published') do nothing;
    select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' and model=p_input->>'model' and state in ('pending','claimed','published') order by (state='published') desc,authorized_at desc,id desc limit 1;
    insert into brain_machine_private.authorization_request(user_id,request_id,job_id,input) values(p_user,(p_input->>'authorization_id')::uuid,j.id,p_input);
   end if;
  else
   select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' order by (state='published') desc,authorized_at desc,id desc limit 1;
  end if;
  if j.id is null then return jsonb_build_object('ok',true,'job',null,'artifact',null,'pins',s->'pins'); end if;
 elsif p_action='claim' then
  v_request_id:=(p_input->>'request_id')::uuid;
  if v_request_id is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select c.job_id into v_job_id from brain_machine_private.claim c where c.user_id=p_user and c.request_id=v_request_id;
  if not found then
   select * into j from brain_machine_private.job where user_id=p_user and state='pending' and expires_at>clock_timestamp() order by authorized_at,id limit 1 for update;
   v_job_id:=j.id;
   if v_job_id is not null then insert into brain_machine_private.claim(user_id,request_id,job_id) values(p_user,v_request_id,v_job_id); end if;
   if v_job_id is not null then update brain_machine_private.job set state='claimed',claimed_at=clock_timestamp() where id=v_job_id; end if;
  end if;
  if v_job_id is null then return jsonb_build_object('ok',true,'job',null); end if;
  select * into j from brain_machine_private.job where id=v_job_id and user_id=p_user for update;
 else
  select * into j from brain_machine_private.job where id=(p_input->>'job_id')::uuid and user_id=p_user for update;
  if j.id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 end if;
 if p_action='revoke' then
  update brain_machine_private.job set revoked_at=coalesce(revoked_at,clock_timestamp()),state='revoked' where id=j.id;
  return jsonb_build_object('ok',true,'job_id',j.id,'state','revoked');
 end if;
 if p_action='feedback_outbox' then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.revision),'[]'::jsonb) into result from
   (select fb.* from brain_machine_private.feedback fb left join brain_machine_private.feedback_receipt a using(event_id) where fb.job_id=j.id and a.event_id is null order by revision limit 20) x;
  return jsonb_build_object('ok',true,'events',result);
 end if;
 if p_action='feedback_ack' then
  ev:=(p_input->>'event_id')::uuid;
  if not exists(select 1 from brain_machine_private.feedback fb where fb.event_id=ev and fb.job_id=j.id and fb.user_id=p_user) or (p_input->>'receipt_id')::uuid is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select receipt_id into existing_receipt from brain_machine_private.feedback_receipt where event_id=ev;
  if found and existing_receipt is distinct from (p_input->>'receipt_id')::uuid then return jsonb_build_object('ok',false,'code','BRAIN_RECEIPT_CONFLICT'); end if;
  insert into brain_machine_private.feedback_receipt(event_id,receipt_id) values(ev,(p_input->>'receipt_id')::uuid) on conflict(event_id) do nothing;
  return jsonb_build_object('ok',true,'event_id',ev,'receipt_id',p_input->>'receipt_id');
 end if;
 select * into r from brain_machine_private.result where brain_machine_private.result.job_id=j.id;
 -- Immutable receipt recovery exports neither original nor analysis after withdrawal.
 if p_action='publish' and r.job_id is not null then
  if r.payload is distinct from p_input->'analysis' or r.digest is distinct from p_input->>'digest' then
   return jsonb_build_object('ok',false,'code','BRAIN_PUBLICATION_CONFLICT'); end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'receipt_id',r.receipt_id,'digest',r.digest);
 end if;
 if p_action='report' then
  if j.state='failed' and j.error_code=p_input->>'error_code' then return jsonb_build_object('ok',true,'job_id',j.id,'state',j.state,'error_code',j.error_code); end if;
  if j.state<>'claimed' or r.job_id is not null or coalesce(p_input->>'error_code','') not in ('invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable') then
   return jsonb_build_object('ok',false,'code','BRAIN_REPORT_CONFLICT'); end if;
  update brain_machine_private.job set state='failed',error_code=p_input->>'error_code' where id=j.id;
  return jsonb_build_object('ok',true,'job_id',j.id,'state','failed','error_code',p_input->>'error_code');
 end if;
 s:=brain_machine_private.source(p_user,j.saved_id);
 if not (s->>'ok')::boolean or s->'pins' is distinct from j.pins then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('load','enqueue') and (j.revoked_at is not null or j.state in ('held','failed','revoked')) then
  return jsonb_build_object('ok',true,'job',to_jsonb(j),'pins',s->'pins','artifact',null,'feedback',null);
 end if;
 if j.revoked_at is not null or j.state in ('held','failed','revoked') or (p_action in ('claim','job','start','publish') and j.expires_at<=clock_timestamp()) then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('claim','job') then
  if j.claimed_at is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
  return s||jsonb_build_object('job',to_jsonb(j),'job_id',j.id,'recipe',j.recipe,'model',j.model);
 end if;
 if p_action='start' then
  if j.state<>'claimed' or j.claimed_at is null or (p_input->>'execution_id')::uuid is null then return jsonb_build_object('ok',false,'code','BRAIN_START_CONFLICT'); end if;
  if exists(select 1 from brain_machine_private.execution e where e.job_id=j.id and e.execution_id is distinct from (p_input->>'execution_id')::uuid) then return jsonb_build_object('ok',false,'code','BRAIN_START_CONFLICT'); end if;
  insert into brain_machine_private.execution(job_id,execution_id) values(j.id,(p_input->>'execution_id')::uuid) on conflict(job_id) do nothing;
  return jsonb_build_object('ok',true,'job_id',j.id,'execution_id',p_input->>'execution_id');
 end if;
 select * into r from brain_machine_private.result where brain_machine_private.result.job_id=j.id;
 if p_action='publish' then
  if not exists(select 1 from brain_machine_private.execution e where e.job_id=j.id) then return jsonb_build_object('ok',false,'code','BRAIN_NOT_STARTED'); end if;
  if j.claimed_at is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
  if coalesce(p_input->>'digest','') !~ '^[a-f0-9]{64}$' or not brain_machine_private.valid_result(p_input->'analysis',j,s->>'body') then
   return jsonb_build_object('ok',false,'code','BRAIN_INVALID_ANALYSIS'); end if;
  if r.job_id is not null and (r.payload is distinct from p_input->'analysis' or r.digest is distinct from p_input->>'digest') then
   return jsonb_build_object('ok',false,'code','BRAIN_PUBLICATION_CONFLICT'); end if;
  if r.job_id is null then
   insert into brain_machine_private.result(job_id,payload,digest) values(j.id,p_input->'analysis',p_input->>'digest') returning * into r;
   update brain_machine_private.job set state='published' where id=j.id;
  end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'receipt_id',r.receipt_id,'digest',r.digest);
 end if;
 if p_action='feedback' then
  if r.job_id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_PUBLISHED'); end if;
  ev:=(p_input->>'event_id')::uuid;
  if ev is null or coalesce(p_input->>'value','') not in ('useful','not_useful','needs_correction') or coalesce(p_input->>'expected_revision','') !~ '^[0-9]+$' then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select * into f from brain_machine_private.feedback where event_id=ev;
  if found then
   if f.user_id is distinct from p_user or f.job_id is distinct from j.id or f.value is distinct from p_input->>'value' or f.revision is distinct from (p_input->>'expected_revision')::bigint+1 then
    return jsonb_build_object('ok',false,'code','BRAIN_EVENT_CONFLICT'); end if;
   return jsonb_build_object('ok',true,'feedback',to_jsonb(f));
  end if;
  select coalesce(max(x.revision),0) into v_revision from brain_machine_private.feedback x where x.job_id=j.id;
  if v_revision is distinct from (p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','BRAIN_FEEDBACK_CONFLICT'); end if;
  insert into brain_machine_private.feedback(event_id,user_id,job_id,revision,value) values(ev,p_user,j.id,v_revision+1,p_input->>'value') returning * into f;
  return jsonb_build_object('ok',true,'feedback',to_jsonb(f));
 end if;
 if p_action not in ('enqueue','load') then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_ACTION'); end if;
 select * into f from brain_machine_private.feedback x where x.job_id=j.id order by x.revision desc limit 1;
 return jsonb_build_object('ok',true,'job',to_jsonb(j),'pins',s->'pins','artifact',r.payload,'feedback_delivery',case when f.event_id is null then null when exists(select 1 from brain_machine_private.feedback_receipt a where a.event_id=f.event_id) then 'acknowledged' else 'pending' end,'feedback',case when f.event_id is null then null else to_jsonb(f) end);
end $$;
alter table brain_machine_private.job enable row level security;
alter table brain_machine_private.claim enable row level security;
alter table brain_machine_private.execution enable row level security;
alter table brain_machine_private.authorization_request enable row level security;
alter table brain_machine_private.result enable row level security;
alter table brain_machine_private.feedback enable row level security;
alter table brain_machine_private.feedback_receipt enable row level security;
revoke all on all tables in schema brain_machine_private from public,anon,authenticated,service_role;
revoke all on all functions in schema brain_machine_private from public,anon,authenticated,service_role;
revoke all on function public.brain_machine_access(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.brain_machine_access(uuid,text,jsonb) to service_role;
commit;
