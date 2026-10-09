-- Synthetic export reference tests; fixtures are rolled back, not historical consent.
begin;
create role synthetic_exporter nologin;
grant usage on schema auth,public,pa_revocation_candidate to synthetic_exporter;
grant select on public.content_item,public.pa_bridge_grant,public.pa_bridge_scope,pa_revocation_candidate.snapshot,pa_revocation_candidate.feed to synthetic_exporter;
grant execute on function pa_revocation_candidate.export_reference(uuid,uuid,uuid,uuid,jsonb,jsonb) to synthetic_exporter;
grant execute on function public.my_workspace_ids(),auth.uid() to synthetic_exporter;
create policy synthetic_export_content on public.content_item for select to synthetic_exporter using(current_setting('pa_test.content_visible',true) is distinct from 'no');
create policy synthetic_export_grant on public.pa_bridge_grant for select to synthetic_exporter using(current_setting('pa_test.grant_visible',true) is distinct from 'no');
create policy synthetic_export_scope on public.pa_bridge_scope for select to synthetic_exporter using(current_setting('pa_test.scope_visible',true)='yes');
do $$
declare u uuid:=gen_random_uuid();ws uuid:=gen_random_uuid();src uuid:=gen_random_uuid();ci uuid:=gen_random_uuid();g uuid:=gen_random_uuid();r jsonb;first_feed text;
begin
 insert into auth.users values(u);
 insert into workspace(id,name,owner_id) values(ws,'Synthetic export workspace',u);
 insert into content_item(id,user_id,canonical_id,workspace_id) values(ci,u,src,ws);
 insert into pa_bridge_scope(scope_key,user_id,workspace_id) values(u::text||':'||ws::text,u,ws);
 -- Existing legacy grant with no observed snapshot is never auto-backfilled by a read.
 alter table public.pa_bridge_grant disable trigger capture_grant;
 insert into pa_bridge_grant values(u,g,src,'{}',jsonb_build_object('grant_id',g));
 alter table public.pa_bridge_grant enable trigger capture_grant;
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'legacy grant exported'; end if;
 if exists(select 1 from pa_revocation_candidate.snapshot where user_id=u) or exists(select 1 from pa_revocation_candidate.feed where user_id=u) then raise exception 'read created cutover state';end if;
 update pa_bridge_grant set policy=policy where user_id=u and grant_id=g;
 r:=pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g));
 if r is null or r->>'grant_version'<>'1' or r->>'source_id'<>src::text or r->'owner_scope'->>'workspace_id'<>ws::text then raise exception 'active reference mismatch';end if;
 first_feed:=r->>'feed_id';
 -- Prove actual migration uniqueness, not an assumed scalar-query convention.
 begin insert into pa_bridge_grant values(u,g,src,'{}',jsonb_build_object('grant_id',g));raise exception 'duplicate grant accepted';exception when unique_violation then null;end;
 begin insert into content_item(id,user_id,canonical_id,workspace_id) values(gen_random_uuid(),u,src,ws);raise exception 'duplicate source accepted';exception when unique_violation then null;end;
 set local role synthetic_exporter;
 perform set_config('pa_test.scope_visible','yes',true);
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is null then raise exception 'real invoker could not export';end if;
 perform set_config('pa_test.content_visible','no',true);
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'hidden content exported';end if;
 perform set_config('pa_test.content_visible','yes',true);
 perform set_config('pa_test.grant_visible','no',true);
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'hidden grant exported';end if;
 perform set_config('pa_test.grant_visible','yes',true);
 perform set_config('pa_test.scope_visible','no',true);
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'hidden scope exported';end if;
 reset role;
 if pa_revocation_candidate.export_reference(gen_random_uuid(),ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,ws,gen_random_uuid(),g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,ws,src,gen_random_uuid(),'{}','{}') is not null
 or pa_revocation_candidate.export_reference(null,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,ws,null,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,ws,src,null,'{}','{}') is not null
 or pa_revocation_candidate.export_reference(u,ws,src,g,'{}',null) is not null
 or pa_revocation_candidate.export_reference(u,ws,src,g,null,jsonb_build_object('grant_id',g)) is not null then raise exception 'scope or input mismatch accepted';end if;
 update pa_bridge_grant set policy='{"changed":true}',processing_grant=jsonb_build_object('grant_id',g,'version','new') where user_id=u and grant_id=g;
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or pa_revocation_candidate.export_reference(u,ws,src,g,'{"changed":true}','{}') is not null then raise exception 'stale candidate contents accepted';end if;
 r:=pa_revocation_candidate.export_reference(u,ws,src,g,'{"changed":true}',jsonb_build_object('grant_id',g,'version','new'));
 if r is null or r->>'grant_version'<>'2' or r->>'feed_id'<>first_feed then raise exception 'updated reference mismatch';end if;
 update content_item set bridge_withdrawn_at=clock_timestamp() where id=ci;
 if not exists(select 1 from jsonb_array_elements(pa_revocation_candidate.page(u,ws,(r->>'revocation_seq_at_export')::bigint)->'events') e where e->>'grant_id'=g::text and e->>'grant_version'=r->>'grant_version') then raise exception 'export checkpoint missed later revocation';end if;
 if pa_revocation_candidate.export_reference(u,ws,src,g,'{"changed":true}',jsonb_build_object('grant_id',g,'version','new')) is not null then raise exception 'withdrawn source exported';end if;
 if has_function_privilege('synthetic_feed_reader','pa_revocation_candidate.export_reference(uuid,uuid,uuid,uuid,jsonb,jsonb)','EXECUTE') then raise exception 'feed reader gained export';end if;
 if exists(select 1 from pg_proc where oid='pa_revocation_candidate.export_reference(uuid,uuid,uuid,uuid,jsonb,jsonb)'::regprocedure and prosecdef) then raise exception 'export definer escalation';end if;
end $$;
-- Personal scope, absent scope, and INSERT-already-revoked scope edge.
do $$
declare u uuid:=gen_random_uuid();src uuid:=gen_random_uuid();g uuid:=gen_random_uuid();
begin
 insert into auth.users values(u);
 insert into content_item(id,user_id,canonical_id) values(gen_random_uuid(),u,src);
 insert into pa_bridge_grant values(u,g,src,'{}',jsonb_build_object('grant_id',g));
 if pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'missing scope exported';end if;
 insert into pa_bridge_scope(scope_key,user_id) values(u::text||':personal',u);
 if pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is null then raise exception 'personal reference missing';end if;
 update pa_bridge_grant set policy='{"policy":"changed independently"}' where user_id=u;
 if pa_revocation_candidate.export_reference(u,null,src,g,'{"policy":"changed independently"}',jsonb_build_object('grant_id',g)) is not null then raise exception 'policy-only grant promoted';end if;
 update pa_bridge_scope set revoked_at=clock_timestamp() where user_id=u;
 if pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'revoked scope exported';end if;
 u:=gen_random_uuid();src:=gen_random_uuid();g:=gen_random_uuid();
 insert into auth.users values(u);
 insert into content_item(id,user_id,canonical_id) values(gen_random_uuid(),u,src);
 insert into pa_bridge_grant values(u,g,src,'{}',jsonb_build_object('grant_id',g));
 insert into pa_bridge_scope(scope_key,user_id,revoked_at) values(u::text||':personal',u,clock_timestamp());
 if pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is not null
 or exists(select 1 from pa_revocation_candidate.snapshot where user_id=u and not revoked)
 or (select head from pa_revocation_candidate.feed where user_id=u)<>1 then raise exception 'initial revoked scope missed';end if;
 begin insert into pa_bridge_grant values(u,gen_random_uuid(),src,'{}','{}');raise exception 'grant accepted after scope revocation';exception when others then if sqlerrm<>'scope_revoked' then raise;end if;end;
end $$;
-- Independent export guards must reject even when capture is intentionally disabled.
do $$
declare u uuid;src uuid;g uuid;scenario text;
begin
 foreach scenario in array array['source','scope'] loop
  u:=gen_random_uuid();src:=gen_random_uuid();g:=gen_random_uuid();
  insert into auth.users values(u);
  insert into content_item(id,user_id,canonical_id) values(gen_random_uuid(),u,src);
  insert into pa_bridge_scope(scope_key,user_id) values(u::text||':personal',u);
  insert into pa_bridge_grant values(u,g,src,'{}',jsonb_build_object('grant_id',g));
  if scenario='source' then
   alter table public.content_item disable trigger capture_source_withdrawal;
   update content_item set bridge_withdrawn_at=clock_timestamp() where user_id=u;
   alter table public.content_item enable trigger capture_source_withdrawal;
  else
   alter table public.pa_bridge_scope disable trigger capture_scope_revocation;
   update pa_bridge_scope set revoked_at=clock_timestamp() where user_id=u;
   alter table public.pa_bridge_scope enable trigger capture_scope_revocation;
  end if;
  if not exists(select 1 from pa_revocation_candidate.snapshot where user_id=u and not revoked) then raise exception 'mutation fixture inactive';end if;
  if pa_revocation_candidate.export_reference(u,null,src,g,'{}',jsonb_build_object('grant_id',g)) is not null then raise exception 'independent guard missed %',scenario;end if;
 end loop;
end $$;
rollback;
