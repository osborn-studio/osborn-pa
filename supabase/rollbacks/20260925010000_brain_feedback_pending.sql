-- Disable the new capability without deleting feedback or receipt history.
begin;
drop function if exists public.brain_machine_feedback_pending(uuid,text,jsonb);
drop index if exists brain_machine_private.brain_feedback_owner_delivery;
commit;
