-- Rollback of 20261010100000_access_model: removes every added function, table, column, index and
-- constraint, restores the clients' direct api_tokens privileges and makes the owner a plain user.
-- audit_log rows are kept (append-only trail). Safe to apply twice.
BEGIN;
DROP FUNCTION IF EXISTS public.admin_revoke_service_principal(uuid, uuid);
DROP FUNCTION IF EXISTS public.admin_register_service_principal(text, text, jsonb, text, uuid);
DROP FUNCTION IF EXISTS public.admin_revoke_feature(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.admin_grant_feature(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.resolve_service_principal(text);
DROP FUNCTION IF EXISTS public.resolve_api_token(text);
DROP FUNCTION IF EXISTS public.revoke_api_token(uuid);
DROP FUNCTION IF EXISTS public.issue_api_token(text, text);
DROP FUNCTION IF EXISTS public.access_admin_actor(uuid);
DROP FUNCTION IF EXISTS public.has_feature(uuid, text);
DROP TABLE IF EXISTS public.service_principal;
DROP TABLE IF EXISTS public.feature_grant;
DROP INDEX IF EXISTS public.idx_api_tokens_user_kind_active;
ALTER TABLE public.api_tokens DROP CONSTRAINT IF EXISTS api_tokens_kind_check;
ALTER TABLE public.api_tokens DROP CONSTRAINT IF EXISTS api_tokens_label_check;
ALTER TABLE public.api_tokens DROP COLUMN IF EXISTS kind;
ALTER TABLE public.api_tokens DROP COLUMN IF EXISTS label;
-- Column-level grants go away with the table-level grant; policy "own api_tokens" still scopes rows.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_tokens TO authenticated;
UPDATE public.profiles SET role = 'user', updated_at = now()
  WHERE id = '9f250d89-20be-47bc-9e69-2d8e64ee88e9' AND role = 'admin';
COMMIT;
