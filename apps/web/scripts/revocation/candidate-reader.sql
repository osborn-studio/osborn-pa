-- Candidate scoped DB reader. No login roles or credentials are provisioned here.
create table pa_revocation_candidate.reader_identity (
 login_role_oid oid primary key,login_role_name name not null unique,
 user_id uuid not null,workspace_id uuid
);
revoke all on pa_revocation_candidate.reader_identity from public;
create function pa_revocation_candidate.read_page(after_seq bigint,page_size integer default 100)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare identity pa_revocation_candidate.reader_identity;result pg_catalog.jsonb;
begin
 if pg_catalog.current_setting('transaction_isolation')<>'read committed' then raise exception 'unsupported_revocation_isolation'; end if;
 -- session_user is the authenticated connection identity, not SET ROLE or request input.
 select m.* into identity from pa_revocation_candidate.reader_identity m
 join pg_catalog.pg_roles r on r.oid=m.login_role_oid and r.rolname=m.login_role_name
 where r.rolname=session_user and r.rolcanlogin;
 if not found then raise exception 'revocation_scope_denied'; end if;
 if after_seq is null or after_seq<0 or page_size is null or page_size<1 or page_size>100 then raise exception 'invalid_revocation_cursor'; end if;
 result:=pa_revocation_candidate.page(identity.user_id,identity.workspace_id,after_seq,page_size);
 if result is null then raise exception 'revocation_feed_unavailable'; end if;
 return result;
end $$;
revoke all on function pa_revocation_candidate.read_page(bigint,integer) from public;

-- Candidate-only dedicated definer; operational provisioning must review PUBLIC
-- privileges across the entire target database before admitting any LOGIN reader.
create role pa_revocation_reader_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
grant usage on schema pa_revocation_candidate to pa_revocation_reader_owner;
grant select on pa_revocation_candidate.reader_identity,pa_revocation_candidate.feed,pa_revocation_candidate.event to pa_revocation_reader_owner;
grant execute on function pa_revocation_candidate.page(uuid,uuid,bigint,integer) to pa_revocation_reader_owner;
alter function pa_revocation_candidate.read_page(bigint,integer) owner to pa_revocation_reader_owner;
