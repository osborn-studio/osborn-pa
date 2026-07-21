-- 0018 — saved_urls: global UNIQUE(url) → user-scoped UNIQUE(user_id, url)
--
-- WHY: the table predates multi-tenancy; a second user saving a URL any other
-- user already saved would hit the global constraint and fail. Inventory
-- 2026-07-19 (production, read-only): 215 rows, 1 user, 0 duplicate urls
-- globally AND per-user — so this migration needs no dedup pass and the new
-- index cannot fail to build.
--
-- PAIRED WITH: 0018-saved-urls-user-unique.rollback.sql
-- Lock impact: ALTER TABLE DROP CONSTRAINT takes ACCESS EXCLUSIVE briefly;
-- CREATE UNIQUE INDEX (non-concurrent) locks writes for the build — at 215
-- rows this is milliseconds. If the table ever grows large, switch to
-- CREATE UNIQUE INDEX CONCURRENTLY outside the transaction.

begin;

-- Drop whatever UNIQUE constraint covers exactly (url), regardless of its
-- name (the table was created before versioned migrations; the constraint
-- name in production is unverified — we could not read pg_constraint over
-- REST, so resolve it dynamically).
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.saved_urls'::regclass
      and con.contype = 'u'
      and (
        select array_agg(a.attname order by a.attname)
        from unnest(con.conkey) k
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k
      ) = array['url']::name[]
  loop
    execute format('alter table public.saved_urls drop constraint %I', c.conname);
    raise notice 'dropped global unique constraint: %', c.conname;
  end loop;
end $$;

-- A standalone unique INDEX on (url) (not constraint-backed) would also block
-- cross-user saves — drop that form too.
do $$
declare
  i record;
begin
  for i in
    select idx.relname
    from pg_index x
    join pg_class idx on idx.oid = x.indexrelid
    where x.indrelid = 'public.saved_urls'::regclass
      and x.indisunique
      and x.indnatts = 1
      and not exists (select 1 from pg_constraint pc where pc.conindid = x.indexrelid)
      and (select a.attname from pg_attribute a
           where a.attrelid = x.indrelid and a.attnum = x.indkey[0]) = 'url'
  loop
    execute format('drop index if exists public.%I', i.relname);
    raise notice 'dropped global unique index: %', i.relname;
  end loop;
end $$;

create unique index if not exists uq_saved_urls_user_url
  on public.saved_urls (user_id, url);

commit;

-- Verify (after commit):
--   select indexname from pg_indexes
--    where tablename = 'saved_urls' and indexname = 'uq_saved_urls_user_url';
--   -- and confirm no url-only unique remains:
--   select conname from pg_constraint
--    where conrelid = 'public.saved_urls'::regclass and contype = 'u';
