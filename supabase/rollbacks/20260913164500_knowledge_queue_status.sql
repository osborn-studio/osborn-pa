-- R14.01 rollback: restore only the audited four-state CHECK, without row edits.
-- Disable/fence producers first; roll back capture before this migration.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
set local search_path = pg_catalog, public;
-- Fence both DDL and row writes through validation/replacement/commit.
lock table public.articles_queue in access exclusive mode;
do $$
declare
  status_att smallint;
  guard record;
  guard_count integer := 0;
  guard_definition text;
begin
  -- Ordinary, non-inherited table only: never cascade a guessed change to children.
  if not exists (select 1 from pg_catalog.pg_class where oid='public.articles_queue'::regclass and relkind='r')
      or exists (select 1 from pg_catalog.pg_inherits where inhrelid='public.articles_queue'::regclass
        or inhparent='public.articles_queue'::regclass) then
    raise exception 'QUEUE_STATUS_ROLLBACK: require standalone articles_queue table';
  end if;
  select attnum into status_att from pg_catalog.pg_attribute
    where attrelid='public.articles_queue'::regclass and attname='status'
      and atttypid='pg_catalog.text'::regtype and atttypmod=-1 and not attisdropped;
  if status_att is null then
    raise exception 'QUEUE_STATUS_ROLLBACK: articles_queue.status must be exact text (not varchar, enum or domain)';
  end if;
  -- Inspect ALL status CHECKs before any ALTER. Include whole-row dependencies
  -- and a conflicting use of the audited name on another column/constraint type.
  for guard in select c.* from pg_catalog.pg_constraint c
    where c.conrelid='public.articles_queue'::regclass
      and ((c.contype='c' and (status_att=any(c.conkey) or 0=any(c.conkey)))
        or c.conname='articles_queue_status_check')
  loop
    guard_count := guard_count + 1;
    guard_definition := pg_catalog.pg_get_constraintdef(guard.oid,false);
    if guard_count>1 or guard.conname<>'articles_queue_status_check'
        or guard.contype<>'c' or guard.conkey is distinct from array[status_att]::smallint[]
        or not guard.convalidated or not guard.conislocal or guard.coninhcount<>0
        or guard.connoinherit or guard.condeferrable or guard.condeferred
        or guard_definition not in ('CHECK ((status = ANY (ARRAY[''pending''::text, ''processing''::text, ''synced''::text, ''failed''::text])))', 'CHECK ((status = ANY (ARRAY[''pending''::text, ''processing''::text, ''synced''::text, ''failed''::text, ''waiting_for_body''::text])))') then
      raise exception 'QUEUE_STATUS_ROLLBACK: unknown/different or additional status constraint; manual audit required';
    end if;
  end loop;
  if guard_count=0 and pg_catalog.current_setting('osborn.capture_allow_unconstrained_status',true) is distinct from 'on' then
    raise exception 'QUEUE_STATUS_ROLLBACK: unconstrained text is supported only for explicitly opted-in synthetic/development schemas (osborn.capture_allow_unconstrained_status=on)';
  end if;
  if exists (select 1 from public.articles_queue where status='waiting_for_body') then
    raise exception 'QUEUE_STATUS_ROLLBACK: refusing rollback while waiting_for_body rows exist; no deletion or coercion permitted';
  end if;
  if guard_count=0 then
    -- Explicit old synthetic/development compatibility is a no-op in BOTH
    -- directions. Never infer production support from an unconstrained fixture.
    raise notice 'Explicit synthetic/development unconstrained status compatibility; no constraint changed';
    return;
  end if;
  if guard_definition='CHECK ((status = ANY (ARRAY[''pending''::text, ''processing''::text, ''synced''::text, ''failed''::text])))' then return; end if;
  -- Full recognition above precedes mutation; transaction/lock prevents a
  -- visible unguarded interval. Validation failure restores the original CHECK.
  -- Do not alter NULL/NOT NULL, defaults, ownership, other constraints, or rows.
  alter table public.articles_queue drop constraint articles_queue_status_check;
  alter table public.articles_queue add constraint articles_queue_status_check
    CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text])));
end $$;
commit;
