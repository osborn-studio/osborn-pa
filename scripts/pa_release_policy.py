"""Reviewed application permission policy, shared by rehearsal and release."""
from pa_migration_bundle import literal

CLIENT_DEFINERS = {
    'public.my_workspace_ids()',
    'public.my_writable_workspace_ids()',
    'public.update_own_profile(text,text,text)',
}


def permission_guards(plan, *, existing_only=False):
    entries = plan.get('client_callable_definers', [])
    if (len(entries) != len(CLIENT_DEFINERS) or
        {item.get('signature') for item in entries} != CLIENT_DEFINERS or
        any(item.get('roles') != ['authenticated'] for item in entries)):
        raise RuntimeError('CLIENT_DEFINER_POLICY_UNREVIEWED')
    oids = 'array[' + ','.join('to_regprocedure(' + literal(name) + ')::oid' for name in sorted(CLIENT_DEFINERS)) + ']'
    before = """create temporary table pa_release_prior_objects on commit drop as
      select oid from pg_class;
    """
    after = """do $permission_guard$
    declare approved oid[] := APPROVED_OIDS;
    begin
      if array_position(approved,null) is not null then raise exception 'CLIENT_DEFINER_MISSING' using errcode='PA001'; end if;
      if exists(select 1 from unnest(approved) id join pg_proc p on p.oid=id
                where not p.prosecdef or not has_function_privilege('authenticated',p.oid,'EXECUTE')) then
        raise exception 'CLIENT_DEFINER_REQUIRED_ACCESS_MISSING' using errcode='PA002';
      end if;
      if exists(
        select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where p.prokind in ('f','p') and p.prosecdef
        and (n.nspname='public' or right(n.nspname,8)='_private')
        and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
        and (has_function_privilege('anon',p.oid,'EXECUTE')
          or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')
          or (has_function_privilege('authenticated',p.oid,'EXECUTE') and not p.oid=any(approved)))) then
        raise exception 'APPLICATION_DEFINER_EXECUTE_EXPOSED' using errcode='PA003';
      end if;
      if exists(select 1 from pg_policy pol
        join pg_class c on c.oid=pol.polrelid
        join pg_depend dep on dep.classid='pg_policy'::regclass and dep.objid=pol.oid and dep.refclassid='pg_proc'::regclass
        join pg_proc referenced on referenced.oid=dep.refobjid join pg_namespace n on n.oid=referenced.pronamespace
        cross join (values ('anon'),('authenticated')) caller(name)
        where (n.nspname='public' or right(n.nspname,8)='_private')
        and exists(select 1 from unnest(pol.polroles) target where case when target=0 then true else pg_has_role(caller.name,target,'MEMBER') end)
        and not has_function_privilege(caller.name,dep.refobjid,'EXECUTE')) then
        raise exception 'RLS_FUNCTION_CALLER_DENIED' using errcode='PA004';
      end if;
      if exists(select 1 from pg_rewrite rule
        join pg_class c on c.oid=rule.ev_class
        join pg_depend dep on dep.classid='pg_rewrite'::regclass and dep.objid=rule.oid and dep.refclassid='pg_proc'::regclass
        join pg_proc referenced on referenced.oid=dep.refobjid join pg_namespace n on n.oid=referenced.pronamespace
        cross join (values ('anon'),('authenticated')) caller(name)
        where c.relkind in ('v','m') and (n.nspname='public' or right(n.nspname,8)='_private')
        and has_table_privilege(caller.name,c.oid,'SELECT') and not has_function_privilege(caller.name,dep.refobjid,'EXECUTE')) then
        raise exception 'VIEW_FUNCTION_CALLER_DENIED' using errcode='PA005';
      end if;
      if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where (n.nspname='public' or right(n.nspname,8)='_private')
        and not exists(select 1 from pg_temp.pa_release_prior_objects old where old.oid=c.oid)
        and ((c.relkind in ('r','p') and not c.relrowsecurity)
          or (c.relkind in ('v','m')
            and (has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT'))
            and not coalesce(c.reloptions @> array['security_invoker=true'],false)))) then
        raise exception 'NEW_RELATION_SECURITY_MISSING' using errcode='PA006';
      end if;
    end $permission_guard$;""".replace('APPROVED_OIDS', oids)
    if existing_only:
        before = ''
        # The final block needs a pre-DDL object snapshot. Reconciliation is
        # read-only and checks the preceding full definer/caller policy instead.
        after = after[:after.index('      if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace')] + '    end $permission_guard$;'
    return before, after
