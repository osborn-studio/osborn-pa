\set ON_ERROR_STOP on
insert into auth.users values ('11111111-1111-4111-8111-111111111111');
insert into saved_urls(id,user_id,title,content,url) values ('44444444-4444-4444-8444-444444444444','11111111-1111-4111-8111-111111111111','Synthetic','Synthetic text','https://example.test');
insert into content_item(id,user_id,canonical_id,saved_url_id) values ('55555555-5555-4555-8555-555555555555','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444');
insert into pa_source_link(user_id,saved_url_id,content_item_id) values ('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555');
select pa_bridge_snapshot('11111111-1111-4111-8111-111111111111','55555555-5555-4555-8555-555555555555','44444444-4444-4444-8444-444444444444','Synthetic text',true);
do $$
declare u uuid:='11111111-1111-4111-8111-111111111111';item uuid:='44444444-4444-4444-8444-444444444444';g uuid:='33333333-3333-4333-8333-333333333333'; cfg jsonb;sc jsonb;event_id uuid:=gen_random_uuid();p jsonb;n bigint;
begin
 sc:=jsonb_build_object('user_id',u,'workspace_id',null);
 cfg:=jsonb_build_object('rights',jsonb_build_object('owner_scope',sc,'redistribution','allowed'),'grant',jsonb_build_object('scope',sc,'grant_id',g));
 perform pa_bridge_event(u,item,event_id,'rights.changed',0,cfg);
 if (select count(*) from pa_revocation_candidate.snapshot)<>1 then raise exception 'initial snapshot';end if;
 perform pa_bridge_event(u,item,event_id,'rights.changed',0,cfg);
 if (select count(*) from pa_revocation_candidate.snapshot)<>1 then raise exception 'duplicate snapshot';end if;
 perform pa_bridge_event(u,item,gen_random_uuid(),'knowledge.read',1);
 if (select head from pa_revocation_candidate.feed)<>0 then raise exception 'reader event polluted revocation head';end if;
 cfg:=jsonb_set(cfg,'{rights,redistribution}','"denied"');
 perform pa_bridge_event(u,item,gen_random_uuid(),'rights.changed',2,cfg);
 if (select head from pa_revocation_candidate.feed)<>1 or (select count(*) from pa_revocation_candidate.snapshot)<>2 then raise exception 'version change';end if;
 if (select policy->>'redistribution' from pa_revocation_candidate.snapshot where version=1)<>'allowed' then raise exception 'snapshot overwritten';end if;
 perform pa_revocation_candidate.revoke_version(u,g,1);
 if (select head from pa_revocation_candidate.feed)<>1 then raise exception 'duplicate revocation';end if;
 begin
  perform pa_revocation_candidate.revoke_version(u,g,2);
  raise exception 'synthetic rollback';
 exception when others then if sqlerrm<>'synthetic rollback' then raise;end if;end;
 if (select head from pa_revocation_candidate.feed)<>1 or (select revoked from pa_revocation_candidate.snapshot where version=2) then raise exception 'partial rollback';end if;
 perform pa_bridge_event(u,item,gen_random_uuid(),'source.withdrawn',3);
 if (select head from pa_revocation_candidate.feed)<>2 then raise exception 'withdrawal not published';end if;
 perform pa_bridge_event(u,item,gen_random_uuid(),'scope.revoked',4);
 if (select head from pa_revocation_candidate.feed)<>2 then raise exception 'scope duplicate';end if;
 p:=pa_revocation_candidate.page(u,null,0,1);
 if p->>'through_seq'<>'1' or p->>'latest_seq'<>'2' or jsonb_array_length(p->'events')<>1 then raise exception 'pagination';end if;
 p:=pa_revocation_candidate.page(u,null,1,100);
 if p->>'through_seq'<>'2' or p->'events'->0->>'monotonic_seq'<>'2' then raise exception 'sequence gap';end if;
 p:=pa_revocation_candidate.page(u,null,2,100);
 if jsonb_array_length(p->'events')<>0 or p->>'latest_seq'<>'2' then raise exception 'heartbeat';end if;
 if pa_revocation_candidate.page(gen_random_uuid(),null,0,100) is not null then raise exception 'cross owner';end if;
 if pa_revocation_candidate.page(u,null,3,100) is not null then raise exception 'future cursor';end if;
 if pa_revocation_candidate.page(u,null,0,101) is not null then raise exception 'unbounded page';end if;
 begin update pa_bridge_grant set processing_grant=processing_grant||'{"new":true}';raise exception 'revoked scope accepted';
 exception when others then if sqlerrm<>'scope_revoked' then raise;end if;end;
end $$;
select pa_revocation_candidate.page('11111111-1111-4111-8111-111111111111',null,0,100);
-- Independent fixtures cover installed-before-observation, direct no-op, scope-only and deletion paths.
do $$
declare u uuid:=gen_random_uuid();src uuid:=gen_random_uuid();ci uuid:=gen_random_uuid();g uuid:=gen_random_uuid();src2 uuid:=gen_random_uuid();ci2 uuid:=gen_random_uuid();g2 uuid:=gen_random_uuid();sc text;
begin
 sc:=u::text||':personal';insert into auth.users values(u);
 insert into content_item(id,user_id,canonical_id) values(ci,u,src),(ci2,u,src2);
 alter table public.pa_bridge_grant disable trigger capture_grant;
 insert into pa_bridge_grant values(u,g,src,'{}','{}');
 alter table public.pa_bridge_grant enable trigger capture_grant;
 update content_item set bridge_withdrawn_at=clock_timestamp() where id=ci;
 if (select head from pa_revocation_candidate.feed where scope_key=sc)<>1 then raise exception 'legacy withdrawal missed';end if;
 insert into pa_bridge_grant values(u,g2,src2,'{}','{}');
 update pa_bridge_grant set policy=policy where user_id=u and grant_id=g2;
 if (select count(*) from pa_revocation_candidate.snapshot where user_id=u and grant_id=g2)<>1 then raise exception 'trigger noop';end if;
 begin update content_item set canonical_id=gen_random_uuid() where id=ci2;raise exception 'source mutation allowed';
 exception when others then if sqlerrm<>'scope_rebinding_required' then raise;end if;end;
 insert into pa_bridge_scope(scope_key,user_id) values(sc,u);
 update pa_bridge_scope set revoked_at=clock_timestamp() where scope_key=sc;
 if (select head from pa_revocation_candidate.feed where scope_key=sc)<>2 then raise exception 'scope-only withdrawal missed';end if;
 begin update pa_bridge_grant set policy='{"changed":true}' where user_id=u and grant_id=g2;raise exception 'scope-only grant update allowed';
 exception when others then if sqlerrm<>'scope_revoked' then raise;end if;end;
 begin truncate public.pa_bridge_grant;raise exception 'truncate allowed';exception when others then if sqlerrm<>'revocation_truncate_forbidden' then raise;end if;end;
end $$;
do $$
declare u uuid:=gen_random_uuid();src uuid:=gen_random_uuid();ci uuid:=gen_random_uuid();g uuid:=gen_random_uuid();sc text;
begin
 sc:=u::text||':personal';insert into auth.users values(u);insert into content_item(id,user_id,canonical_id) values(ci,u,src);
 insert into pa_bridge_grant values(u,g,src,'{}','{}');delete from pa_bridge_grant where user_id=u;
 if (select head from pa_revocation_candidate.feed where scope_key=sc)<>1 then raise exception 'grant delete missed';end if;
 begin insert into pa_bridge_grant values(u,g,src,'{}','{}');raise exception 'deleted grant reused';exception when others then if sqlerrm<>'revoked_grant_reuse' then raise;end if;end;
 g:=gen_random_uuid();insert into pa_bridge_grant values(u,g,src,'{}','{}');delete from content_item where id=ci;
 if (select head from pa_revocation_candidate.feed where scope_key=sc)<>2 then raise exception 'source delete missed';end if;
end $$;
do $$
declare u uuid:=gen_random_uuid();ws uuid:=gen_random_uuid();src uuid:=gen_random_uuid();ci uuid:=gen_random_uuid();g uuid:=gen_random_uuid();p jsonb;
begin
 insert into auth.users values(u);insert into workspace(id,name,owner_id) values(ws,'Synthetic workspace',u);
 insert into content_item(id,user_id,canonical_id,workspace_id) values(ci,u,src,ws);
 insert into pa_bridge_grant values(u,g,src,'{}','{}');
 update pa_bridge_grant set policy='{"changed":true}',processing_grant='{"changed":true}' where user_id=u;
 p:=pa_revocation_candidate.page(u,ws,0);
 if p->'owner_scope'->>'workspace_id'<>ws::text or p->>'latest_seq'<>'1' then raise exception 'workspace feed mismatch';end if;
 if pa_revocation_candidate.page(u,null,0) is not null then raise exception 'workspace leaked to personal';end if;
 begin update content_item set workspace_id=null where id=ci;raise exception 'workspace move accepted';exception when others then if sqlerrm<>'scope_rebinding_required' then raise;end if;end;
end $$;
do $$
declare before_head bigint;before_count bigint;u uuid:='11111111-1111-4111-8111-111111111111';
begin
 select head into before_head from pa_revocation_candidate.feed where user_id=u;
 select count(*) into before_count from pa_revocation_candidate.snapshot;
 begin update content_item set bridge_withdrawn_at=null where user_id=u;raise exception 'reset allowed';exception when others then if sqlerrm<>'irreversible_revocation' then raise;end if;end;
 begin update pa_bridge_scope set revoked_at=null where user_id=u;raise exception 'reset allowed';exception when others then if sqlerrm<>'irreversible_revocation' then raise;end if;end;
 begin delete from pa_bridge_scope where user_id=u;raise exception 'delete scope allowed';exception when others then if sqlerrm<>'immutable_revocation_control' then raise;end if;end;
 begin truncate pa_bridge_scope;raise exception 'truncate scope allowed';exception when others then if sqlerrm<>'immutable_revocation_control' then raise;end if;end;
 begin update pa_revocation_candidate.feed set head=head-1 where user_id=u;raise exception 'head rollback allowed';exception when others then if sqlerrm<>'immutable_revocation_log' then raise;end if;end;
 begin update pa_revocation_candidate.snapshot set revoked=false where user_id=u;raise exception 'snapshot reset allowed';exception when others then if sqlerrm<>'immutable_revocation_log' then raise;end if;end;
 begin delete from pa_revocation_candidate.event where user_id=u;raise exception 'event removal allowed';exception when others then if sqlerrm<>'immutable_revocation_log' then raise;end if;end;
 begin truncate pa_revocation_candidate.event;raise exception 'event truncate allowed';exception when others then if sqlerrm<>'immutable_revocation_log' then raise;end if;end;
 begin truncate pa_revocation_candidate.snapshot cascade;raise exception 'snapshot truncate allowed';exception when others then if sqlerrm<>'immutable_revocation_log' then raise;end if;end;
 if (select head from pa_revocation_candidate.feed where user_id=u)<>before_head or (select count(*) from pa_revocation_candidate.snapshot)<>before_count then raise exception 'failed control changed state';end if;
end $$;
