-- Keep the private authorization tables consistent with the release RLS guard.
-- Existing ACLs and SECURITY DEFINER ownership remain authoritative; no policy
-- grants direct row access to API roles.
begin;
set local lock_timeout='5s';
alter table brain_machine_private.jev_grant enable row level security;
alter table brain_machine_private.jev_revocation enable row level security;
commit;
