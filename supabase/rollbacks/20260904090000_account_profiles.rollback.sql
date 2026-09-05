begin;

drop trigger if exists on_auth_user_profile_email_changed on auth.users;
drop trigger if exists on_auth_user_profile_created on auth.users;
drop function if exists public.sync_profile_email();
drop function if exists public.handle_new_profile();
drop function if exists public.update_own_profile(text, text, text);
drop table if exists public.profiles;

commit;
