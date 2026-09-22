-- New synthetic owner isolated from S1 regression fixtures.
insert into auth.users values('66666666-6666-4666-8666-666666666666');
insert into saved_urls(id,user_id,title,content,url) values('77777777-7777-4777-8777-777777777777','66666666-6666-4666-8666-666666666666','S3 engineering sample','Explicit file delivery preserves event identity.','https://example.test/s3');
select pa_bridge_capture('66666666-6666-4666-8666-666666666666','77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888','S3 engineering sample','https://example.test/s3','manual','knowledge',null,true);
do $$
declare u uuid:='66666666-6666-4666-8666-666666666666'; item uuid:='77777777-7777-4777-8777-777777777777'; typ text; rev int:=0; eid uuid; r jsonb; again jsonb;
begin
 foreach typ in array array['worth_reading','defer','not_relevant','changed_view','action_taken'] loop
  eid:=gen_random_uuid();
  r:=pa_bridge_event(u,item,eid,'reading.value.'||typ,rev,'{"phase":"after_reading","reason":"Synthetic conformance feedback","rubric_version":"pa-reading-value/1.0"}');
  again:=pa_bridge_event(u,item,eid,'reading.value.'||typ,rev,'{"phase":"after_reading","reason":"Synthetic conformance feedback","rubric_version":"pa-reading-value/1.0"}');
  if again->>'status'<>'duplicate' or r->'event'->>'phase'<>'after_reading' or r->'event'->>'plan_id' is not null or (r->'event'->>'state_revision')::int<>rev+1 then raise exception 'value_conformance_failed'; end if;
  begin
   perform pa_bridge_event(u,item,eid,'reading.value.'||typ,rev,'{"phase":"after_reading","reason":"changed","rubric_version":"pa-reading-value/1.0"}');
   raise exception 'should_conflict';
  exception when others then if sqlerrm<>'idempotency_conflict' then raise; end if; end;
  rev:=rev+1;
 end loop;
 if exists(select 1 from saved_urls where id=item and (read_at is not null or starred_at is not null or archived_at is not null)) then raise exception 'value_changed_behavior'; end if;
 if not pa_reader_ready() then raise exception 'reader_not_ready'; end if;
end $$;
-- Consumer cursor never trusts a remote max; contiguous local acknowledgements only.
do $$
declare u uuid:='66666666-6666-4666-8666-666666666666'; e record; r jsonb; cur bigint;
begin
 for e in select * from pa_bridge_outbox where user_id=u order by producer_sequence desc loop
  perform pa_reader_delivery(u,e.event_id,repeat('a',64),'pending');
  r:=pa_reader_delivery(u,e.event_id,repeat('a',64),'delivered','{"synthetic":true}');
  perform pa_reader_delivery(u,e.event_id,repeat('a',64),'delivered','{"synthetic":true}');
  select cursor into cur from pa_brain_cursor where user_id=u;
  if e.producer_sequence>1 and cur<>0 then raise exception 'cursor_skipped_gap'; end if;
 end loop;
 if cur<>5 then raise exception 'cursor_not_contiguous'; end if;
 if exists(select 1 from pa_brain_delivery where user_id=u and attempts<>1) then raise exception 'ack_changed_attempts'; end if;
end $$;
-- More than one page behind a permanent gap: future events remain eligible.
do $$
declare u uuid:='66666666-6666-4666-8666-666666666666'; item uuid:='77777777-7777-4777-8777-777777777777'; i int; e jsonb; state jsonb;
begin
 for i in 5..109 loop
  e:=pa_bridge_event(u,item,gen_random_uuid(),'knowledge.starred',i)->'event';
  if i=5 then perform pa_reader_delivery(u,(e->>'event_id')::uuid,repeat('b',64),'blocked',null,'policy_blocked');
  elsif i<105 then perform pa_reader_delivery(u,(e->>'event_id')::uuid,repeat('b',64),'delivered','{"synthetic":true}'); end if;
 end loop;
 if jsonb_array_length(pa_reader_pending(u,null,false))<>5 then raise exception 'blocked_gap_starved_newer_events'; end if;
 state:=pa_reader_delivery_state(u,null);
 if (state->>'blocked_count')::int<>1 or (state->'deliveries'->0->>'producer_sequence')::int<>6 then raise exception 'old_blocker_hidden_by_window'; end if;
 if (state->>'cursor')::int<>5 then raise exception 'cursor_skipped_blocked_event'; end if;
end $$;
