\set ON_ERROR_STOP on
insert into auth.users values ('11111111-1111-4111-8111-111111111111'),('99999999-9999-4999-8999-999999999999');
insert into saved_urls(id,user_id,title,content,url) values ('44444444-4444-4444-8444-444444444444','11111111-1111-4111-8111-111111111111','Engineering sample','An immutable snapshot preserves captured text.','https://example.org/bridge');
insert into content_item(id,user_id,canonical_id,saved_url_id,title_norm,url_norm) values ('55555555-5555-4555-8555-555555555555','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444','Engineering sample','https://example.org/bridge');
insert into pa_source_link(user_id,saved_url_id,content_item_id) values ('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555');
select pa_bridge_snapshot('11111111-1111-4111-8111-111111111111','55555555-5555-4555-8555-555555555555','44444444-4444-4444-8444-444444444444','An immutable snapshot preserves captured text.',true);
do $$
declare u uuid:='11111111-1111-4111-8111-111111111111'; s uuid:='44444444-4444-4444-8444-444444444444'; c uuid:='55555555-5555-4555-8555-555555555555';
  v jsonb; v2 jsonb; e jsonb; e2 jsonb; rev bigint;
begin
 v:=pa_bridge_snapshot(u,c,s,'An immutable snapshot preserves captured text.',true);
 update saved_urls set title='Renamed engineering sample' where id=s;
 update content_item set title_norm='Renamed engineering sample' where id=c;
 v2:=pa_bridge_snapshot(u,c,s,'An immutable snapshot preserves captured text.',true);
 if v->>'version_id'<>v2->>'version_id' then raise exception 'rename changed version'; end if;
 update saved_urls set content='Changed content at the same URL.' where id=s;
 v2:=pa_bridge_snapshot(u,c,s,'Changed content at the same URL.',true);
 if v->>'version_id'=v2->>'version_id' or v->>'source_id'<>v2->>'source_id' then raise exception 'version identity'; end if;
 if (select raw_sha256 from pa_source_version where version_id=(v->>'version_id')::uuid)<>v->>'raw_sha256' then raise exception 'old version changed'; end if;
 begin update pa_source_version set raw_text='tamper' where version_id=(v->>'version_id')::uuid; raise exception 'mutation allowed'; exception when others then if sqlerrm<>'immutable_record' then raise; end if; end;
 begin perform pa_bridge_snapshot('99999999-9999-4999-8999-999999999999',c,s,'secret',true); raise exception 'other owner allowed'; exception when others then if sqlerrm<>'scope_denied' then raise; end if; end;
 e:=pa_bridge_event(u,s,'66666666-6666-4666-8666-666666666666','knowledge.read',0);
 e2:=pa_bridge_event(u,s,'66666666-6666-4666-8666-666666666666','knowledge.read',0);
 if e2->>'status'<>'duplicate' or e->'event'<>e2->'event' then raise exception 'idempotency failed'; end if;
 begin perform pa_bridge_event(u,s,'66666666-6666-4666-8666-666666666666','knowledge.unread',0); raise exception 'conflict allowed'; exception when others then if sqlerrm<>'idempotency_conflict' then raise; end if; end;
 perform pa_bridge_event(u,s,'77777777-7777-4777-8777-777777777777','knowledge.unread',1);
 perform pa_bridge_event(u,s,'88888888-8888-4888-8888-888888888888','knowledge.read',2);
 begin perform pa_bridge_event(u,s,gen_random_uuid(),'knowledge.unread',1); raise exception 'stale allowed'; exception when others then if sqlerrm<>'revision_conflict' then raise; end if; end;
 perform pa_bridge_event(u,s,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','knowledge.archived',3);
 if (select count(*) from pa_bridge_outbox)<>4 or (select count(*) from pa_bridge_outbox where envelope->>'event_type'='knowledge.read')<>2 then raise exception 'archive fabricated read'; end if;
 if not exists(select 1 from saved_urls where id=s and read_at is not null and archived_at is not null and bridge_revision=4) then raise exception 'state projection'; end if;
end $$;
-- Atomic capture reuses stored identity, even when a renamed title derives a new UUID.
do $$
declare result jsonb;
begin
 result:=pa_bridge_capture('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444','cccccccc-cccc-4ccc-8ccc-cccccccccccc','Another title','https://example.org/bridge','web','url',null,true);
 if result->>'canonicalId'<>'22222222-2222-4222-8222-222222222222' or (select count(*) from pa_source_version)<>2 then raise exception 'capture identity or version drift'; end if;
end $$;
-- Force event insert failure AFTER state mutation, and assert rollback of state and scope sequence.
create function public.s1_inject_failure() returns trigger language plpgsql as $$ begin raise exception 'injected_outbox_failure'; end $$;
create trigger s1_failure before insert on pa_bridge_outbox for each row execute function s1_inject_failure();
do $$ begin
 begin perform pa_bridge_event('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444',gen_random_uuid(),'knowledge.unread',4); raise exception 'fault not injected'; exception when others then if sqlerrm<>'injected_outbox_failure' then raise; end if; end;
 if not exists(select 1 from saved_urls where bridge_revision=4 and read_at is not null) or (select max(sequence) from pa_bridge_scope)<>4 then raise exception 'partial transaction committed'; end if;
end $$;
drop trigger s1_failure on pa_bridge_outbox; drop function s1_inject_failure();
-- The service RPC is not callable by anon/authenticated, and new tables have no client grants.
do $$ begin
 if has_function_privilege('authenticated','public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE') or has_function_privilege('anon','public.pa_bridge_snapshot(uuid,uuid,uuid,text,boolean)','EXECUTE') or has_table_privilege('authenticated','pa_source_version','SELECT') then raise exception 'client privilege leak'; end if;
end $$;
select 'S1 PostgreSQL transaction, CAS, immutable-version, owner-isolation checks passed' as result;

create table s1_export_fixture(payload jsonb);
-- Rights grants, source withdrawal and scope revocation share the same ordered outbox.
do $$
declare u uuid:='11111111-1111-4111-8111-111111111111'; s uuid:='44444444-4444-4444-8444-444444444444'; scope jsonb; cfg jsonb;
begin
 scope:=jsonb_build_object('user_id',u,'workspace_id',null);
 cfg:=jsonb_build_object('rights',jsonb_build_object('policy_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','version','1.0','owner_scope',scope,'classification','public','external_processing','deny','allowed_processors','[]'::jsonb,'redistribution','allowed','basis_ref','fixture:user-authorized-engineering-example','approved_by',u,'approved_at','2026-09-22T08:00:00.000Z','valid_until','2027-09-22T08:00:00.000Z'),
  'grant',jsonb_build_object('grant_id','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','scope',scope,'input_selector',jsonb_build_object('source_ids',jsonb_build_array('22222222-2222-4222-8222-222222222222'),'domains','[]'::jsonb),'purpose','local_brain_processing','recipient_system','brain-local','valid_until','2027-09-22T08:00:00.000Z','basis_ref','fixture:user-authorized-engineering-example','confirmed_by',u,'confirmed_at','2026-09-22T08:00:00.000Z'));
 perform pa_bridge_event(u,s,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','rights.changed',4,cfg);
 if not exists(select 1 from pa_bridge_grant where user_id=u) then raise exception 'grant not persisted'; end if;
 insert into s1_export_fixture values(pa_bridge_export_snapshot(u,s,null,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
 perform pa_bridge_event(u,s,'dddddddd-dddd-4ddd-8ddd-dddddddddddd','source.withdrawn',5);
 begin perform pa_bridge_export_snapshot(u,s,null,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'); raise exception 'withdrawn exported'; exception when others then if sqlerrm<>'source_withdrawn' then raise; end if; end;
 perform pa_bridge_event(u,s,'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','scope.revoked',6);
 begin perform pa_bridge_export_snapshot(u,s,null,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'); raise exception 'revoked exported'; exception when others then if sqlerrm<>'scope_revoked' then raise; end if; end;
 if (select max(sequence) from pa_bridge_scope)<>7 or not exists(select 1 from saved_urls where id=s and bridge_withdrawn_at is not null) or not exists(select 1 from pa_bridge_scope where revoked_at is not null) then raise exception 'control state missing'; end if;
 if (select count(*) from pa_bridge_outbox)<>7 then raise exception 'control event missing'; end if;
 if not exists(select 1 from content_item where bridge_withdrawn_at is not null) then raise exception 'canonical source tombstone missing'; end if;
end $$;

-- Existing reader items remain actionable even before canonical repair; unknown history is explicit.
insert into saved_urls(id,user_id,title,content,url) values ('12121212-1212-4212-8212-121212121212','99999999-9999-4999-8999-999999999999','Legacy','Legacy body','https://example.org/legacy');
do $$
declare e jsonb; v jsonb;
begin
 e:=pa_bridge_event('99999999-9999-4999-8999-999999999999','12121212-1212-4212-8212-121212121212','13131313-1313-4313-8313-131313131313','knowledge.read',0);
 if e->'event'->'source_ref'<>'null'::jsonb or e->'event'->>'history_completeness'<>'unknown' then raise exception 'legacy history fabricated'; end if;
 begin perform pa_bridge_event('11111111-1111-4111-8111-111111111111','12121212-1212-4212-8212-121212121212',gen_random_uuid(),'knowledge.read',0); raise exception 'foreign event allowed'; exception when others then if sqlerrm<>'scope_denied' then raise; end if; end;
 begin perform pa_bridge_capture('11111111-1111-4111-8111-111111111111','12121212-1212-4212-8212-121212121212',gen_random_uuid(),'Foreign','https://example.org/legacy','web','url',null,true); raise exception 'foreign capture allowed'; exception when others then if sqlerrm<>'scope_denied' then raise; end if; end;
 v:=pa_bridge_capture('99999999-9999-4999-8999-999999999999','12121212-1212-4212-8212-121212121212','14141414-1414-4414-8414-141414141414','New canonical','https://example.org/legacy','web','url',null,true);
 if v->>'bridgeState'<>'ready' then raise exception 'fresh canonical capture failed'; end if;
 perform pa_bridge_capture('99999999-9999-4999-8999-999999999999','12121212-1212-4212-8212-121212121212',gen_random_uuid(),'Rename without URL',null,null,'content',null,true);
 if not exists(select 1 from content_item where id=(v->>'contentItemId')::uuid and url_norm='https://example.org/legacy') then raise exception 'lost URL'; end if;
 begin delete from pa_source_version where version_id=(v->>'versionId')::uuid; raise exception 'delete allowed'; exception when others then if sqlerrm<>'immutable_record' then raise; end if; end;
 begin delete from pa_bridge_outbox where event_id='13131313-1313-4313-8313-131313131313'; raise exception 'event delete allowed'; exception when others then if sqlerrm<>'immutable_record' then raise; end if; end;
 if pa_bridge_ready()->>'ready'<>'true' then raise exception 'readiness failed'; end if;
end $$;
-- Ambiguous old identities require an explicit, owner-scoped link; no automatic merge.
insert into saved_urls(id,user_id,title,content,url) values ('15151515-1515-4515-8515-151515151515','99999999-9999-4999-8999-999999999999','Ambiguous','Body','https://example.org/ambiguous');
insert into content_item(id,user_id,canonical_id,title_norm,url_norm) values
 ('16161616-1616-4616-8616-161616161616','99999999-9999-4999-8999-999999999999','17171717-1717-4717-8717-171717171717','A','https://example.org/ambiguous'),
 ('18181818-1818-4818-8818-181818181818','99999999-9999-4999-8999-999999999999','19191919-1919-4919-8919-191919191919','B','https://example.org/ambiguous');
do $$ declare v jsonb; begin
 begin perform pa_bridge_capture('99999999-9999-4999-8999-999999999999','15151515-1515-4515-8515-151515151515',gen_random_uuid(),'Ambiguous','https://example.org/ambiguous','web','url',null,true); raise exception 'ambiguity allowed'; exception when others then if sqlerrm<>'ambiguous_identity' then raise; end if; end;
 perform pa_bridge_link('99999999-9999-4999-8999-999999999999','15151515-1515-4515-8515-151515151515','16161616-1616-4616-8616-161616161616');
 v:=pa_bridge_capture('99999999-9999-4999-8999-999999999999','15151515-1515-4515-8515-151515151515',gen_random_uuid(),'Ambiguous','https://example.org/ambiguous','web','url',null,false);
 if not exists(select 1 from pa_source_version where version_id=(v->>'versionId')::uuid and extraction_status='content_unavailable' and raw_text is null) then raise exception 'unavailable body fabricated'; end if;
 begin perform pa_bridge_link('99999999-9999-4999-8999-999999999999','15151515-1515-4515-8515-151515151515','18181818-1818-4818-8818-181818181818'); raise exception 'reassignment allowed'; exception when others then if sqlerrm<>'mapping_conflict' then raise; end if; end;
end $$;
-- An already-exportable source cannot silently leave the consumer's scope/cursor.
insert into workspace(id,kind,name,owner_id) values('20202020-2020-4020-8020-202020202020','org','Fixture workspace','11111111-1111-4111-8111-111111111111');
do $$ begin
 begin update content_item set workspace_id='20202020-2020-4020-8020-202020202020' where id='55555555-5555-4555-8555-555555555555'; raise exception 'scope move allowed without control event'; exception when others then if sqlerrm<>'bridge_scope_change_requires_rights_revocation' then raise; end if; end;
end $$;
-- Two saved aliases keep independent snapshot pointers without alternating exports or unbounded re-snapshot churn.
insert into saved_urls(id,user_id,title,content,url) values ('21212121-2121-4212-8212-212121212121','99999999-9999-4999-8999-999999999999','Alias','Different alias text','https://example.org/legacy');
do $$ declare first_version uuid; first_item uuid; amount bigint; a jsonb; begin
 select content_item_id,version_id into first_item,first_version from pa_source_link where saved_url_id='12121212-1212-4212-8212-121212121212';
 perform pa_bridge_capture('99999999-9999-4999-8999-999999999999','21212121-2121-4212-8212-212121212121',gen_random_uuid(),'Alias','https://example.org/legacy','web','url',null,true);
 select count(*) into amount from pa_source_version;
 a:=pa_bridge_snapshot('99999999-9999-4999-8999-999999999999',first_item,'12121212-1212-4212-8212-121212121212','Legacy body',true);
 if a->>'version_id'<>first_version::text or (select count(*) from pa_source_version)<>amount then raise exception 'alias churn'; end if;
 if (select version_id from pa_source_link where saved_url_id='12121212-1212-4212-8212-121212121212')= (select version_id from pa_source_link where saved_url_id='21212121-2121-4212-8212-212121212121') then raise exception 'alias version overwritten'; end if;
end $$;
