-- Rollback of 20261011120000_channel_binding: removes every added function, trigger and table and
-- restores the clients' direct channel_identities privileges (policy "own channel_identities" from
-- 20260703191700 still scopes rows). audit_log rows are kept (append-only trail). Safe to apply twice.
BEGIN;
DROP FUNCTION IF EXISTS public.feature_grant_users(text);
DROP FUNCTION IF EXISTS public.admin_bind_channel(uuid, text, text, uuid);
DROP FUNCTION IF EXISTS public.channel_unbind(text);
DROP FUNCTION IF EXISTS public.channel_binding_status(text);
DROP FUNCTION IF EXISTS public.channel_binding_for(uuid, text);
DROP FUNCTION IF EXISTS public.channel_link_complete(text, text, text);
DROP FUNCTION IF EXISTS public.channel_link_begin(text);
DROP FUNCTION IF EXISTS public.channel_binding_write(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.channel_binding_lock(uuid, text);
DROP TRIGGER IF EXISTS trg_channel_identities_unverify ON public.channel_identities;
DROP FUNCTION IF EXISTS public.channel_identities_unverify();
DROP TABLE IF EXISTS public.channel_link_nonce;
DROP TABLE IF EXISTS public.channel_binding;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.channel_identities TO authenticated;
COMMIT;
