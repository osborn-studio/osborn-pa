-- R42 TEST-FIRST STUB rollback only. The stub cannot commit v2 receipts.
-- Implementation must replace this with an empty-v2-use guarded rollback that
-- refuses after v2 use and restores original v1 functions without erasing receipts.
begin;
drop function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean);
commit;
