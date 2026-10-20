-- Rollback of 20261020100000_drop_owner_defaults.sql: restore the CONSTANT owner default on the four
-- tables (the observation functions are not recreated; rerun 20261010120000 for that).
-- HARD LIMIT (second-user design §3.1 step 4): only while the owner is the sole account. With a second
-- user, a restored default would file other people's rows under the owner — fix the writer instead.
BEGIN;
DO $$
DECLARE v_users bigint; v_owner bigint;
BEGIN
  SELECT count(*) INTO v_users FROM auth.users;
  SELECT count(*) INTO v_owner FROM auth.users WHERE id = '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
  -- Exactly one account AND it is the owner: after an account erasure the sole remaining user could be
  -- someone else, and a default pointing at a deleted owner would only produce FK failures (Codex r1).
  IF v_users <> 1 OR v_owner <> 1 THEN
    RAISE EXCEPTION 'rollback refused: % auth users (owner present: %); an owner default is only allowed when the owner is the sole account', v_users, v_owner;
  END IF;
END $$;
ALTER TABLE public.saved_urls      ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.goals           ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.calendar_events ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.app_state       ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
COMMIT;
