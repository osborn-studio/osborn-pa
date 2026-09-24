-- Separate purpose authorization: DeepSeek jobs never imply TypeSafe consent.
begin;
set local lock_timeout='5s';
create table brain_machine_private.jev_grant (
 id uuid primary key, user_id uuid not null references auth.users(id),
 job_id uuid not null references brain_machine_private.job(id), pins jsonb not null,
 created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
 check(expires_at>created_at)
);
create table brain_machine_private.jev_revocation (
 grant_id uuid primary key references brain_machine_private.jev_grant(id),
 revoked_at timestamptz not null default clock_timestamp()
);
create trigger immutable_jev_grant before update or delete on brain_machine_private.jev_grant for each row execute function brain_machine_private.immutable();
create trigger immutable_jev_revocation before update or delete on brain_machine_private.jev_revocation for each row execute function brain_machine_private.immutable();
create trigger immutable_jev_grant_truncate before truncate on brain_machine_private.jev_grant for each statement execute function brain_machine_private.immutable();
create trigger immutable_jev_revocation_truncate before truncate on brain_machine_private.jev_revocation for each statement execute function brain_machine_private.immutable();
revoke all on brain_machine_private.jev_grant,brain_machine_private.jev_revocation from public,anon,authenticated,service_role;
create function public.brain_jev_access(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' set lock_timeout='2s' as $$
declare g brain_machine_private.jev_grant; j brain_machine_private.job; s jsonb; epoch bigint; keys text[]; gid uuid; jid uuid;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'BRAIN_READ_COMMITTED_REQUIRED'; end if;
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or p_action is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 select array_agg(k order by k) into keys from jsonb_object_keys(p_input) k;
 if (p_action='shadow_authorize' and keys is distinct from array['authorize_typesafe','grant_id','job_id','pins']) or
    (p_action='shadow_revoke' and keys is distinct from array['grant_id','job_id']) or
    (p_action='shadow_check' and keys is distinct from array['grant_id','job_id']) or
    p_action not in ('shadow_authorize','shadow_revoke','shadow_check') then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 gid:=(p_input->>'grant_id')::uuid; jid:=(p_input->>'job_id')::uuid;
 if gid is null or jid is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 -- Same owner -> job -> source order as brain_machine_access; serialized with revoke/capture.
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 if epoch is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 select * into j from brain_machine_private.job where id=jid and user_id=p_user for update;
 if not found then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 select * into g from brain_machine_private.jev_grant where id=gid and user_id=p_user and job_id=jid;
 if p_action='shadow_revoke' then
  if g.id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
  insert into brain_machine_private.jev_revocation(grant_id) values(g.id) on conflict do nothing;
  return jsonb_build_object('ok',true,'grant_id',g.id,'job_id',jid,'state','revoked');
 end if;
 if j.revoked_at is not null or j.state not in ('pending','claimed','published') or j.expires_at<=clock_timestamp() then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD'); end if;
 s:=brain_machine_private.source(p_user,j.saved_id);
 if s->'ok' is distinct from 'true'::jsonb or s->'pins' is distinct from j.pins then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD'); end if;
 if p_action='shadow_authorize' then
  if p_input->'authorize_typesafe' is distinct from 'true'::jsonb or p_input->'pins' is distinct from j.pins then return jsonb_build_object('ok',false,'code','BRAIN_AUTHORIZATION_REQUIRED'); end if;
  if g.id is null then
   if exists(select 1 from brain_machine_private.jev_grant other_grant where other_grant.job_id=j.id and other_grant.expires_at>clock_timestamp() and not exists(select 1 from brain_machine_private.jev_revocation r where r.grant_id=other_grant.id)) then
    return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD');
   end if;
   insert into brain_machine_private.jev_grant(id,user_id,job_id,pins,expires_at)
    values(gid,p_user,jid,j.pins,least(j.expires_at,clock_timestamp()+interval '24 hours')) on conflict do nothing;
   select * into g from brain_machine_private.jev_grant where id=gid and user_id=p_user and job_id=jid;
  end if;
 end if;
 if g.id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 if g.pins is distinct from j.pins or g.expires_at<=clock_timestamp() or exists(select 1 from brain_machine_private.jev_revocation where grant_id=g.id) then return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD'); end if;
 if p_action='shadow_check' and j.state not in ('claimed','published') then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
 return jsonb_build_object('ok',true,'grant',jsonb_build_object('protocol','pa-brain-jev-grant/1','id',g.id,'job_id',j.id,'owner',p_user,'pins',g.pins,'provider','typesafe','purpose','evidence_shadow','model','jev-1.13.0','expires_at',g.expires_at,'checked_at',clock_timestamp()));
exception when invalid_text_representation then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
end $$;
revoke all on function public.brain_jev_access(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.brain_jev_access(uuid,text,jsonb) to service_role;
commit;
