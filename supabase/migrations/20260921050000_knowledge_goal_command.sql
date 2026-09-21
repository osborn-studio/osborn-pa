-- Source-bound goal confirmation. No task store, automatic creation, or rollout activation.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $$ begin
  if current_user in ('anon','authenticated','service_role') then raise exception 'GOAL_COMMAND_OWNER_REQUIRED'; end if;
  if to_regclass('public.goals') is null or to_regclass('public.review_items') is null
    or to_regclass('public.knowledge_action_links') is null or to_regclass('public.activity_events') is null
    or to_regclass('public.knowledge_legacy_import') is null
    or to_regprocedure('knowledge_fence_private.permit(uuid,text,text,uuid,jsonb)') is null then
    raise exception 'GOAL_COMMAND_SCHEMA_REQUIRED'; end if;
  perform user_id,title,column_name,status,notes,source_channel,target_date,due_at,timezone,rollover_policy,
    priority_score,priority_reason,pinned_priority,parent_goal_id,scheduled_at,start_at,end_at from public.goals limit 0;
  perform user_id,lane,source_type,source_id,status,resolved_action,resolved_at,updated_at from public.review_items limit 0;
  perform user_id,knowledge_id,target_type,target_id,decision_snapshot from public.knowledge_action_links limit 0;
  perform user_id,event_type,entity_type,entity_id,source_channel,metadata from public.activity_events limit 0;
end $$;
alter table public.knowledge_capture_account add column if not exists goal_command_enabled boolean not null default false;
create table if not exists public.knowledge_goal_receipt (
  user_id uuid not null references auth.users(id), intent_uuid uuid not null,
  review_id uuid not null, saved_url_id uuid not null, item_id uuid not null,
  request jsonb not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key(user_id,intent_uuid), unique(user_id,review_id),
  foreign key(user_id,item_id) references public.content_item(user_id,id)
);
alter table public.knowledge_goal_receipt enable row level security;
revoke all on public.knowledge_goal_receipt from public,anon,authenticated,service_role;
create schema if not exists knowledge_goal_private;
revoke all on schema knowledge_goal_private from public,anon,authenticated,service_role;

-- Shared lock order: account -> saved -> item -> owned review -> receipt/goal.
-- Capture revisions are immutable. Never derive body evidence from queue placeholders.
create or replace function knowledge_goal_private.source(p_user uuid,p_saved uuid,p_review uuid)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare s public.saved_urls; i public.content_item; r public.knowledge_content_revision; v public.review_items;
  epoch bigint; enabled boolean; mapped uuid; imported uuid; n bigint;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'GOAL_READ_COMMITTED_REQUIRED'; end if;
  if p_user is null or p_saved is null or p_review is null then raise exception 'INVALID_GOAL_COMMAND'; end if;
  select capture_epoch,goal_command_enabled into epoch,enabled from public.knowledge_capture_account where user_id=p_user for update;
  if not found then raise exception 'GOAL_NOT_FOUND'; end if;
  if not enabled then raise exception 'GOAL_COMMAND_DISABLED'; end if;
  select * into s from public.saved_urls where user_id=p_user and id=p_saved for update;
  if not found then raise exception 'GOAL_NOT_FOUND'; end if;
  select count(*),min(id::text)::uuid into n,mapped from public.content_item where user_id=p_user and saved_url_id=p_saved;
  if n=0 then raise exception 'GOAL_SOURCE_REQUIRED'; end if;
  if n<>1 then raise exception 'GOAL_MAPPING_CONFLICT'; end if;
  select item_id into imported from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved;
  if found and imported is distinct from mapped then raise exception 'GOAL_MAPPING_CONFLICT'; end if;
  select * into i from public.content_item where user_id=p_user and id=mapped and saved_url_id=p_saved for update;
  if not found or i.removed_at is not null then raise exception 'GOAL_NOT_FOUND'; end if;
  if i.identity_state is distinct from 'resolved' then raise exception 'GOAL_SOURCE_REQUIRED'; end if;
  select * into v from public.review_items where user_id=p_user and id=p_review for update;
  if not found or v.lane<>'knowledge' or v.source_type<>'saved_url' or v.source_id<>p_saved then
    raise exception 'GOAL_NOT_FOUND'; end if;
  select * into r from public.knowledge_content_revision where user_id=p_user and item_id=i.id and id=i.current_revision_id;
  if not found or r.format not in ('text','markdown') or r.body_text is null or btrim(r.body_text)=''
    or octet_length(r.body_text)>2097152 or r.body_hash is distinct from encode(sha256(convert_to(r.body_text,'UTF8')),'hex')
    or r.extraction_state not in ('partial','complete') then raise exception 'GOAL_SOURCE_REQUIRED'; end if;
  return jsonb_build_object('pin',jsonb_build_object('item_id',i.id,'revision_id',r.id,'body_hash',r.body_hash,
    'capture_epoch',epoch::text,'review_hash',encode(sha256(convert_to(to_jsonb(v)::text,'UTF8')),'hex')),
    'source',jsonb_build_object('canonical_id',i.canonical_id,'canonical_path',i.canonical_path,'url',i.url_norm,
      'title',i.title_norm,'extraction_state',r.extraction_state,'extractor_version',r.extractor_version),
    'review_status',v.status);
end $$;

create or replace function public.knowledge_goal_preflight(p_user uuid,p_saved uuid,p_review uuid)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare result jsonb;
begin
  result:=knowledge_goal_private.source(p_user,p_saved,p_review);
  if result->>'review_status' not in ('pending','snoozed') then raise exception 'GOAL_REVIEW_RESOLVED'; end if;
  return result;
end $$;

create or replace function public.knowledge_goal_confirm(p_user uuid,p_saved uuid,p_review uuid,p_intent uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare context jsonb; prior public.knowledge_goal_receipt; g jsonb; pin jsonb; k text;
  target public.goals; link public.knowledge_action_links; result jsonb; request jsonb;
  quote_text text; body text; permit_id uuid; stamp timestamptz:=now();
begin
  if p_intent is null or jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>32768
    or p_payload->'confirmed' is distinct from 'true'::jsonb
    or exists(select 1 from jsonb_object_keys(p_payload) keys(key) where keys.key not in ('confirmed','pin','goal','selected_quote')) then
    raise exception 'INVALID_GOAL_COMMAND'; end if;
  g:=p_payload->'goal'; pin:=p_payload->'pin'; quote_text:=p_payload->>'selected_quote';
  if jsonb_typeof(g) is distinct from 'object' or jsonb_typeof(pin) is distinct from 'object'
    or jsonb_typeof(g->'text') is distinct from 'string' or length(btrim(g->>'text')) not between 1 and 500
    or coalesce(g->>'column','') not in ('inbox','today','tomorrow','this_week','next_week','this_month','next_month','this_year','lifetime')
    or coalesce(g->>'status','todo') not in ('todo','in_progress','done','blocked','deferred','cancelled')
    or (g ? 'clientColumnIntent' and g->>'clientColumnIntent' is distinct from g->>'column')
    or (g ? 'source' and g->>'source' is distinct from 'knowledge')
    or coalesce(g->>'rolloverPolicy','automatic') not in ('automatic','manual','pinned')
    or (p_payload ? 'selected_quote' and (jsonb_typeof(p_payload->'selected_quote')<>'string' or length(quote_text) not between 1 and 4096))
    or exists(select 1 from jsonb_object_keys(g) keys(key) where keys.key not in ('text','column','clientColumnIntent','status','source','note',
      'targetDate','dueAt','timezone','rolloverPolicy','priorityScore','priorityReason','pinnedPriority','parentGoalId','scheduledAt','startAt','endAt'))
    or (select count(*) from jsonb_object_keys(pin))<>5
    or exists(select 1 from jsonb_object_keys(pin) keys(key) where keys.key not in ('item_id','revision_id','body_hash','capture_epoch','review_hash')) then
    raise exception 'INVALID_GOAL_COMMAND'; end if;
  if jsonb_typeof(pin->'capture_epoch') is distinct from 'string'
    or coalesce(pin->>'capture_epoch','') !~ '^(0|[1-9][0-9]{0,15})$'
    or coalesce(pin->>'body_hash','') !~ '^[a-f0-9]{64}$'
    or coalesce(pin->>'review_hash','') !~ '^[a-f0-9]{64}$'
    or coalesce(pin->>'item_id','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    or coalesce(pin->>'revision_id','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then
    raise exception 'INVALID_GOAL_COMMAND'; end if;
  foreach k in array array['text','column','clientColumnIntent','status','source','note','targetDate','dueAt','timezone',
    'rolloverPolicy','priorityReason','parentGoalId','scheduledAt','startAt','endAt'] loop
    if g ? k and jsonb_typeof(g->k) not in ('string','null') then raise exception 'INVALID_GOAL_COMMAND'; end if;
  end loop;
  if length(g->>'note')>8000 or length(g->>'priorityReason')>2000 or length(g->>'timezone')>100
    or (g ? 'pinnedPriority' and jsonb_typeof(g->'pinnedPriority')<>'boolean')
    or (g ? 'priorityScore' and jsonb_typeof(g->'priorityScore')<>'number') then raise exception 'INVALID_GOAL_COMMAND'; end if;
  context:=knowledge_goal_private.source(p_user,p_saved,p_review);
  request:=jsonb_build_object('saved_url_id',p_saved,'review_id',p_review,'payload',p_payload);
  select * into prior from public.knowledge_goal_receipt where user_id=p_user and intent_uuid=p_intent;
  if found then
    if prior.request<>request then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return prior.result; -- A receipt acknowledges history, never reapplies it or rebases a pin.
  end if;
  if exists(select 1 from public.knowledge_goal_receipt where user_id=p_user and review_id=p_review)
    or context->>'review_status' not in ('pending','snoozed') then raise exception 'GOAL_REVIEW_RESOLVED'; end if;
  if pin is distinct from context->'pin' then raise exception 'GOAL_SOURCE_STALE'; end if;
  if quote_text is not null then
    select body_text into body from public.knowledge_content_revision where user_id=p_user
      and item_id=(pin->>'item_id')::uuid and id=(pin->>'revision_id')::uuid;
    if strpos(body,quote_text)=0 then raise exception 'GOAL_QUOTE_MISMATCH'; end if;
  end if;
  if nullif(g->>'parentGoalId','') is not null then
    perform 1 from public.goals where user_id=p_user and id=(g->>'parentGoalId')::uuid for share;
    if not found then raise exception 'GOAL_NOT_FOUND'; end if;
  end if;
  -- Match canonical-goals.js: omitted optional fields use live database defaults.
  insert into public.goals(user_id,title,column_name,status,source_channel,notes)
    values(p_user,g->>'text',g->>'column',coalesce(g->>'status','todo'),'knowledge',nullif(g->>'note',''))
    returning * into target;
  if g ?| array['targetDate','dueAt','timezone','rolloverPolicy','priorityScore','priorityReason','pinnedPriority','parentGoalId','scheduledAt','startAt','endAt'] then
    update public.goals set
      target_date=case when g ? 'targetDate' then nullif(g->>'targetDate','')::date else target.target_date end,
      due_at=case when g ? 'dueAt' then nullif(g->>'dueAt','')::timestamptz else target.due_at end,
      timezone=case when g ? 'timezone' then coalesce(nullif(g->>'timezone',''),'Asia/Shanghai') else target.timezone end,
      rollover_policy=case when g ? 'rolloverPolicy' then g->>'rolloverPolicy' else target.rollover_policy end,
      priority_score=case when g ? 'priorityScore' then (g->>'priorityScore')::numeric else target.priority_score end,
      priority_reason=case when g ? 'priorityReason' then nullif(g->>'priorityReason','') else target.priority_reason end,
      pinned_priority=case when g ? 'pinnedPriority' then (g->>'pinnedPriority')::boolean else target.pinned_priority end,
      parent_goal_id=case when g ? 'parentGoalId' then nullif(g->>'parentGoalId','')::uuid else target.parent_goal_id end,
      scheduled_at=case when g ? 'scheduledAt' then nullif(g->>'scheduledAt','')::timestamptz else target.scheduled_at end,
      start_at=case when g ? 'startAt' then nullif(g->>'startAt','')::timestamptz else target.start_at end,
      end_at=case when g ? 'endAt' then nullif(g->>'endAt','')::timestamptz else target.end_at end
    where user_id=p_user and id=target.id returning * into target;
  end if;
  insert into public.knowledge_action_links(user_id,knowledge_id,target_type,target_id,decision_snapshot)
    values(p_user,p_saved,'goal',target.id::text,jsonb_build_object('action','create_goal','input',g,'intent_uuid',p_intent,
      'review_id',p_review,'pin',pin,'selected_quote',quote_text,'source',context->'source')) returning * into link;
  permit_id:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',p_saved,
    jsonb_build_object('action_state','converted','actionized_at',stamp));
  update public.saved_urls set action_state='converted',actionized_at=stamp where user_id=p_user and id=p_saved;
  perform knowledge_fence_private.finish(permit_id);
  update public.review_items set status='resolved',resolved_action='create_goal',resolved_at=stamp,updated_at=stamp
    where user_id=p_user and id=p_review;
  insert into public.activity_events(user_id,event_type,entity_type,entity_id,source_channel,metadata)
    values(p_user,'knowledge.actionized','knowledge',p_saved::text,'knowledge',jsonb_build_object('action','create_goal',
      'target_type','goal','target_id',target.id,'intent_uuid',p_intent,'review_id',p_review,'item_id',pin->>'item_id'));
  result:=jsonb_build_object('ok',true,'intent_uuid',p_intent,'goal',to_jsonb(target),'link',to_jsonb(link));
  insert into public.knowledge_goal_receipt(user_id,intent_uuid,review_id,saved_url_id,item_id,request,result)
    values(p_user,p_intent,p_review,p_saved,(pin->>'item_id')::uuid,request,result);
  return result;
end $$;
revoke all on all functions in schema knowledge_goal_private from public,anon,authenticated,service_role;
revoke all on function public.knowledge_goal_preflight(uuid,uuid,uuid),
  public.knowledge_goal_confirm(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.knowledge_goal_preflight(uuid,uuid,uuid),
  public.knowledge_goal_confirm(uuid,uuid,uuid,uuid,jsonb) to service_role;
commit;
