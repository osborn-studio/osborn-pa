-- Rollback for 0018 — restore global UNIQUE(url) on saved_urls.
--
-- SAFE ONLY IF no cross-user duplicate urls exist (true at migration time:
-- 0 duplicates over 215 rows / 1 user). If the app has since accepted
-- same-url saves from different users, this CREATE will fail — resolve those
-- rows first or do not roll back.

begin;

drop index if exists public.uq_saved_urls_user_url;

-- Recreate the pre-0018 shape as a named constraint (canonical default name).
alter table public.saved_urls
  add constraint saved_urls_url_key unique (url);

commit;
