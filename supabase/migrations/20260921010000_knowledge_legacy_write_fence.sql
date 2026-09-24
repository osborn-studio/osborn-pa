-- Account-scoped legacy projection fence. Installs no policy/activation rows.
-- Requires canonical capture, legacy compatibility and materialization migrations.
-- Default compatibility keeps legacy writes, but all writes require READ COMMITTED
-- and TRUNCATE is denied. Never use this as proof that filesystem writers stopped.
BEGIN;
DO $$
DECLARE rel regclass; fn regprocedure;
BEGIN
  IF current_user IN ('anon','authenticated','service_role') THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
  FOREACH fn IN ARRAY ARRAY['public.knowledge_capture(uuid,jsonb,text)'::regprocedure,
    'public.knowledge_capture_legacy(uuid,jsonb,jsonb)'::regprocedure,
    'public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text)'::regprocedure] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
      WHERE p.oid=fn AND r.rolname=current_user AND p.prosecdef) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
  END LOOP;
  IF to_regclass('public.knowledge_legacy_import') IS NULL THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_SCHEMA_REQUIRED'; END IF;
  FOREACH rel IN ARRAY ARRAY['public.saved_urls'::regclass,'public.articles_queue'::regclass] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE oid=rel AND relkind='r')
      OR EXISTS(SELECT 1 FROM pg_catalog.pg_inherits WHERE inhrelid=rel OR inhparent=rel)
      OR EXISTS(SELECT 1 FROM pg_catalog.pg_rewrite WHERE ev_class=rel)
      OR EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid=rel AND NOT tgisinternal
        AND tgname NOT IN ('knowledge_legacy_write_guard','knowledge_legacy_no_truncate'))
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a ON a.attrelid=rel AND a.attname='user_id'
        WHERE c.conrelid=rel AND c.contype='f' AND c.confrelid='auth.users'::regclass AND c.confdeltype IN ('a','r','c') AND c.conkey=ARRAY[a.attnum]
          AND c.confkey=ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid='auth.users'::regclass AND attname='id' AND NOT attisdropped)])
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=rel AND attname='user_id'
        AND atttypid='uuid'::regtype AND attnotnull AND NOT attisdropped)
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=rel AND attname='id'
        AND atttypid='uuid'::regtype AND attnotnull AND NOT attisdropped) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_SCHEMA_REQUIRED'; END IF;
  END LOOP;
END $$;

CREATE SCHEMA IF NOT EXISTS knowledge_fence_private;
REVOKE ALL ON SCHEMA knowledge_fence_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE IF NOT EXISTS public.knowledge_legacy_write_policies (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  policy_version integer NOT NULL DEFAULT 1 CHECK(policy_version=1),
  activated_capture_epoch bigint NOT NULL CHECK(activated_capture_epoch>=0),
  activated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.knowledge_legacy_write_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_legacy_write_policies FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE IF NOT EXISTS knowledge_fence_private.write_context (
  transaction_id xid8 NOT NULL,
  permit_id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  relation_name text NOT NULL CHECK(relation_name IN ('saved_urls','articles_queue')),
  operation text NOT NULL CHECK(operation IN ('INSERT','UPDATE')),
  row_id uuid,
  expected jsonb NOT NULL CHECK(jsonb_typeof(expected)='object' AND expected<>'{}'::jsonb),
  PRIMARY KEY(transaction_id,permit_id),
  CHECK(operation='INSERT' OR row_id IS NOT NULL)
);
ALTER TABLE knowledge_fence_private.write_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON knowledge_fence_private.write_context FROM PUBLIC,anon,authenticated,service_role;

-- Private invoker helper, never granted to an application role. Approved
-- SECURITY DEFINER bodies issue one exact DML permit and clean it immediately.
CREATE OR REPLACE FUNCTION knowledge_fence_private.permit(p_user uuid,p_relation text,p_op text,p_id uuid,p_expected jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE result uuid;
BEGIN
  IF p_user IS NULL OR p_expected IS NULL OR jsonb_typeof(p_expected)<>'object' OR p_expected='{}' THEN
    RAISE EXCEPTION 'KNOWLEDGE_FENCE_INVALID_PERMIT'; END IF;
  INSERT INTO knowledge_fence_private.write_context(transaction_id,user_id,relation_name,operation,row_id,expected)
    VALUES(pg_current_xact_id(),p_user,p_relation,p_op,p_id,p_expected) RETURNING permit_id INTO result;
  RETURN result;
END $$;
CREATE OR REPLACE FUNCTION knowledge_fence_private.finish(p_permit uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  DELETE FROM knowledge_fence_private.write_context WHERE transaction_id=pg_current_xact_id() AND permit_id=p_permit;
$$;

-- Strict subset equality plus a closed remainder: no unlisted column can
-- change on UPDATE, including future additive columns. On INSERT only known
-- generated timestamps/id and reviewed defaults may be omitted; every other
-- unlisted column must be NULL. New non-null defaults therefore fail closed.
CREATE OR REPLACE FUNCTION knowledge_fence_private.matches(p_op text,p_relation text,p_old jsonb,p_new jsonb,p_expected jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog SET timezone='UTC' AS $$
DECLARE keys text[]; rest jsonb; e record; defaults jsonb;
BEGIN
  IF p_new IS NULL THEN RETURN false; END IF;
  FOR e IN SELECT key,value FROM jsonb_each(p_expected) LOOP
    IF NOT(p_new ? e.key) OR p_new->e.key IS DISTINCT FROM e.value THEN RETURN false; END IF;
  END LOOP;
  SELECT array_agg(key) INTO keys FROM jsonb_object_keys(p_expected) AS x(key);
  IF p_op='UPDATE' THEN
    RETURN p_new->'id'=p_old->'id' AND p_new->'user_id'=p_old->'user_id'
      AND p_new-keys=p_old-keys;
  END IF;
  IF p_op<>'INSERT' THEN RETURN false; END IF;
  IF p_new->>'id' IS NULL THEN RETURN false; END IF;
  IF p_new ? 'created_at' AND p_new->'created_at'<>'null'::jsonb AND p_new->'created_at' IS DISTINCT FROM to_jsonb(now()) THEN RETURN false; END IF;
  IF p_new ? 'updated_at' AND p_new->'updated_at'<>'null'::jsonb AND p_new->'updated_at' IS DISTINCT FROM to_jsonb(now()) THEN RETURN false; END IF;
  defaults:=CASE WHEN p_relation='saved_urls' THEN '{"corpus_state":"pending","action_state":"pending","review_priority":50}'::jsonb
    ELSE '{"retry_count":0}'::jsonb END;
  rest:=p_new-keys-ARRAY['id','created_at','updated_at'];
  FOR e IN SELECT key,value FROM jsonb_each(rest) LOOP
    IF e.value<>'null'::jsonb AND (NOT(defaults ? e.key) OR defaults->e.key IS DISTINCT FROM e.value) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION knowledge_fence_private.guard_policy()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' AS $$
DECLARE u uuid; epoch bigint;
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_POLICY_IMMUTABLE' USING ERRCODE='PAK02'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_READ_COMMITTED_REQUIRED' USING ERRCODE='0A000'; END IF;
  u:=CASE WHEN TG_OP='INSERT' THEN NEW.user_id ELSE OLD.user_id END;
  -- Match canonical capture's account-row-first order. Do not lock saved/queue
  -- rows during validation; an in-flight legacy writer may already hold them.
  SELECT capture_epoch INTO epoch FROM public.knowledge_capture_account WHERE user_id=u FOR UPDATE;
  IF NOT FOUND AND TG_OP='INSERT' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_ACCOUNT_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-write-fence:'||u::text,0));
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=u) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_POLICY_IMMUTABLE' USING ERRCODE='PAK02'; END IF;
  IF NEW.activated_capture_epoch IS DISTINCT FROM epoch THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_EPOCH_CHANGED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.knowledge_legacy_write_policies WHERE user_id=u) THEN
    IF EXISTS(SELECT 1 FROM public.saved_urls s WHERE s.user_id=u AND
      (SELECT count(*) FROM public.content_item i WHERE i.user_id=u AND i.saved_url_id=s.id)<>1) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_IMPORT_INCOMPLETE'; END IF;
    IF EXISTS(SELECT 1 FROM public.knowledge_legacy_import m JOIN public.saved_urls s ON s.id=m.saved_url_id AND s.user_id=m.user_id
      WHERE m.user_id=u AND (m.source_hash<>encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex')
        OR NOT EXISTS(SELECT 1 FROM public.content_item i WHERE i.user_id=u AND i.id=m.item_id AND i.saved_url_id=s.id))) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_IMPORTED_ROW_CHANGED'; END IF;
    IF EXISTS(SELECT 1 FROM public.articles_queue q WHERE q.user_id=u AND
      (q.status IN ('pending','processing','failed') OR (q.status='waiting_for_body' AND q.canonical_item_id IS NULL))) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_QUEUE_RECONCILIATION_REQUIRED'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER knowledge_legacy_policy_guard BEFORE INSERT OR UPDATE OR DELETE ON public.knowledge_legacy_write_policies
  FOR EACH ROW EXECUTE FUNCTION knowledge_fence_private.guard_policy();
CREATE OR REPLACE TRIGGER knowledge_legacy_policy_no_truncate BEFORE TRUNCATE ON public.knowledge_legacy_write_policies
  FOR EACH STATEMENT EXECUTE FUNCTION knowledge_fence_private.guard_policy();
CREATE OR REPLACE FUNCTION public.activate_knowledge_legacy_write_fence(p_user uuid,p_expected_epoch bigint)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF p_user IS NULL OR p_expected_epoch IS NULL OR p_expected_epoch<0 THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_USER_REQUIRED' USING ERRCODE='22023'; END IF;
  INSERT INTO public.knowledge_legacy_write_policies(user_id,activated_capture_epoch) VALUES(p_user,p_expected_epoch) ON CONFLICT(user_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.activate_knowledge_legacy_write_fence(uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION knowledge_fence_private.guard_write()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' AS $$
DECLARE protected boolean; accepted boolean; u uuid; pk uuid; old_json jsonb; new_json jsonb;
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED' USING ERRCODE='PAK01'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_READ_COMMITTED_REQUIRED' USING ERRCODE='0A000'; END IF;
  IF TG_OP<>'INSERT' THEN
    old_json:=to_jsonb(OLD);
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('knowledge-write-fence:'||OLD.user_id::text,0));
  END IF;
  IF TG_OP<>'DELETE' THEN
    new_json:=to_jsonb(NEW);
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('knowledge-write-fence:'||NEW.user_id::text,0));
  END IF;
  -- VOLATILE gives a fresh READ COMMITTED policy snapshot after lock wait.
  SELECT EXISTS(SELECT 1 FROM public.knowledge_legacy_write_policies p
    WHERE p.user_id=(old_json->>'user_id')::uuid OR p.user_id=(new_json->>'user_id')::uuid) INTO protected;
  IF TG_OP<>'DELETE' THEN
    u:=NEW.user_id; pk:=NEW.id;
    WITH candidate AS (
      SELECT c.permit_id FROM knowledge_fence_private.write_context c
      WHERE c.transaction_id=pg_current_xact_id() AND c.user_id=u AND c.relation_name=TG_TABLE_NAME AND c.operation=TG_OP
        AND (TG_OP='INSERT' OR c.row_id=pk)
        AND knowledge_fence_private.matches(TG_OP,TG_TABLE_NAME,old_json,new_json,c.expected)
      ORDER BY c.permit_id LIMIT 1
    ) DELETE FROM knowledge_fence_private.write_context c USING candidate x
      WHERE c.transaction_id=pg_current_xact_id() AND c.permit_id=x.permit_id;
    accepted:=FOUND;
    IF accepted THEN RETURN NEW; END IF;
  END IF;
  IF NOT protected THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- No public metadata allowlist yet: derived writers must be reviewed/migrated
  -- before activation. No current_user, GUC or trigger-depth shortcut.
  IF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=OLD.user_id) THEN RETURN OLD; END IF;
    IF TG_TABLE_NAME='articles_queue' AND (old_json->>'canonical_item_id') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.content_item WHERE user_id=OLD.user_id AND id=(old_json->>'canonical_item_id')::uuid) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED' USING ERRCODE='PAK01';
END $$;
CREATE OR REPLACE TRIGGER knowledge_legacy_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.saved_urls
  FOR EACH ROW EXECUTE FUNCTION knowledge_fence_private.guard_write();
CREATE OR REPLACE TRIGGER knowledge_legacy_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.articles_queue
  FOR EACH ROW EXECUTE FUNCTION knowledge_fence_private.guard_write();
CREATE OR REPLACE TRIGGER knowledge_legacy_no_truncate BEFORE TRUNCATE ON public.saved_urls
  FOR EACH STATEMENT EXECUTE FUNCTION knowledge_fence_private.guard_write();
CREATE OR REPLACE TRIGGER knowledge_legacy_no_truncate BEFORE TRUNCATE ON public.articles_queue
  FOR EACH STATEMENT EXECUTE FUNCTION knowledge_fence_private.guard_write();

-- Keep guards active for replication/restore sessions too. Migration owners and
-- superusers remain trusted: they can alter schema or author privileged SQL.
ALTER TABLE public.saved_urls ENABLE ALWAYS TRIGGER knowledge_legacy_write_guard;
ALTER TABLE public.saved_urls ENABLE ALWAYS TRIGGER knowledge_legacy_no_truncate;
ALTER TABLE public.articles_queue ENABLE ALWAYS TRIGGER knowledge_legacy_write_guard;
ALTER TABLE public.articles_queue ENABLE ALWAYS TRIGGER knowledge_legacy_no_truncate;
ALTER TABLE public.knowledge_legacy_write_policies ENABLE ALWAYS TRIGGER knowledge_legacy_policy_guard;
ALTER TABLE public.knowledge_legacy_write_policies ENABLE ALWAYS TRIGGER knowledge_legacy_policy_no_truncate;
CREATE INDEX IF NOT EXISTS idx_content_item_fence_saved ON public.content_item(user_id,saved_url_id);

-- Canonical document bytes must not depend on the caller session timezone.
ALTER FUNCTION public.knowledge_materialization_snapshot(uuid,bigint,uuid) SET timezone='UTC';

create or replace function public.knowledge_capture(p_user uuid,p_capture jsonb,p_origin_kind text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  v_fence_permit uuid; v_fence_row uuid;
  c jsonb := p_capture;
  account_epoch bigint;
  legacy_enabled boolean;
  old_receipt public.knowledge_capture_receipt%rowtype;
  item public.content_item%rowtype;
  event_id uuid;
  receipt_id uuid := gen_random_uuid();
  saved_id uuid;
  queue_id uuid;
  queue_status text;
  revision_id uuid;
  current_revision public.knowledge_content_revision%rowtype;
  candidate_revision_id uuid;
  candidate_metadata jsonb;
  body_format text;
  preserve_current boolean := false;
  extraction_state text := 'link_only';
  raw_body text;
  actual_body_hash text;
  actual_request_hash text;
  semantic text;
  supplied_semantic text := 'null';
  alias_kind text;
  v_alias_hash text;
  alias_version text;
  source_url text;
  title text;
  placeholder text;
  first_collection boolean := false;
  duplicate_collection boolean := false;
  body_changed boolean := false;
  v_result jsonb;
  k text;
  effective_time timestamptz;
  frozen_date date;
begin
  if p_user is null or jsonb_typeof(c) is distinct from 'object' or p_origin_kind is null
      or p_origin_kind not in ('manual','discovery_adoption','import','legacy_unknown','automatic') then
    raise exception 'INVALID_CAPTURE' using errcode='22023';
  end if;
  -- Bound the envelope before expensive hashes/casts. parseCapture applies the
  -- stricter original-request 2 MiB limit; normalized JSON has small overhead.
  if octet_length(c::text)>2*1024*1024+16384 then
    raise exception 'CAPTURE_TOO_LARGE' using errcode='22023';
  end if;
  foreach k in array array['version','type','content','channel','captured_at','intent','processing_mode',
      'request_hash','hash_version','client_event_uuid','effective_captured_at','effective_timezone',
      'timezone_source','local_date','normalization_version','identity_state','extraction_state'] loop
    if jsonb_typeof(c->k) is distinct from 'string' then raise exception 'INVALID_CAPTURE: required string' using errcode='22023'; end if;
  end loop;
  if c->>'version'<>'capture-json-v2.1' or c->>'hash_version'<>'capture-json-v2.1'
      or c->>'normalization_version'<>'url-conservative-v1' or c->>'type' not in ('url','text')
      or c->>'intent' not in ('manual','discovery_adoption','import') or c->>'processing_mode' not in ('async','sync')
      or c->>'identity_state' not in ('resolved','pending_resolution')
      or c->>'extraction_state' not in ('pending','link_only')
      or c->>'timezone_source' not in ('client','account_fallback')
      or jsonb_typeof(c->'time_corrected') is distinct from 'boolean'
      or jsonb_typeof(c->'capture_epoch') is distinct from 'number'
      or (c->>'capture_epoch') !~ '^(0|[1-9][0-9]{0,15})$'
      or (c->>'capture_epoch')::numeric>9007199254740991
      or c->>'client_event_uuid' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or c->>'request_hash' !~ '^[0-9a-f]{64}$'
      or char_length(c->>'channel')>64 or char_length(c->>'effective_timezone')>100
      or char_length(coalesce(c->>'capture_timezone',''))>100
      or (c->'capture_timezone' is distinct from 'null'::jsonb and jsonb_typeof(c->'capture_timezone') is distinct from 'string')
      or btrim(c->>'content')='' or octet_length(c->>'content')>2*1024*1024
      or (p_origin_kind in ('manual','discovery_adoption','import') and p_origin_kind<>c->>'intent')
      or (p_origin_kind='automatic' and c->>'intent'<>'import') then
    raise exception 'INVALID_CAPTURE: shape or provenance' using errcode='22023';
  end if;
  if c->>'captured_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'
      or c->>'effective_captured_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'
      or c->>'local_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or not exists(select 1 from pg_catalog.pg_timezone_names where name=c->>'effective_timezone') then
    raise exception 'INVALID_CAPTURE: time' using errcode='22023';
  end if;
  begin
    effective_time := (c->>'effective_captured_at')::timestamptz;
    frozen_date := (c->>'local_date')::date;
    if extract(year from (c->>'captured_at')::timestamptz)<1970
        or frozen_date<>(effective_time at time zone (c->>'effective_timezone'))::date then
      raise exception 'INVALID_CAPTURE: date';
    end if;
  exception when others then raise exception 'INVALID_CAPTURE: date' using errcode='22023'; end;

  if c->'supplied_body' is distinct from 'null'::jsonb then
    if jsonb_typeof(c->'supplied_body') is distinct from 'object'
        or jsonb_typeof(c#>'{supplied_body,text}') is distinct from 'string'
        or coalesce(c#>>'{supplied_body,format}','') not in ('markdown','text','html')
        or coalesce(c#>>'{supplied_body,coverage}','') not in ('full_page','selection','unknown')
        or btrim(c#>>'{supplied_body,text}')='' then
      raise exception 'INVALID_CAPTURE: supplied body' using errcode='22023';
    end if;
    raw_body := c#>>'{supplied_body,text}';
  elsif c->>'type'='text' then raw_body := c->>'content';
  end if;
  if raw_body is not null then
    if octet_length(raw_body)>2*1024*1024 then raise exception 'CAPTURE_TOO_LARGE' using errcode='22023'; end if;
    actual_body_hash := encode(sha256(convert_to(raw_body,'UTF8')),'hex');
  end if;
  if (c->>'body_hash') is distinct from actual_body_hash
      or c->>'extraction_state'<>(case when raw_body is null then 'link_only' else 'pending' end) then
    raise exception 'INVALID_CAPTURE: body hash/state' using errcode='22023';
  end if;
  -- Match JSON.stringify's fixed semantic key order, including exact UTF8 raw
  -- body hashes. jsonb::text is NOT the request hash serialization.
  if c->'supplied_body'<>'null'::jsonb then
    supplied_semantic := '{"format":'||to_json(c#>>'{supplied_body,format}')::text||',"coverage":'||
      to_json(c#>>'{supplied_body,coverage}')::text||',"body_hash":'||to_json(actual_body_hash)::text||'}';
  end if;
  semantic := '{"version":"capture-json-v2.1","type":'||to_json(c->>'type')::text||
    ',"content":'||to_json(c->>'content')::text||',"channel":'||to_json(c->>'channel')::text||
    ',"capture_epoch":'||(c->>'capture_epoch')||',"captured_at":'||to_json(c->>'captured_at')::text||
    ',"capture_timezone":'||coalesce(to_json(c->>'capture_timezone')::text,'null')||
    ',"intent":'||to_json(c->>'intent')::text||',"processing_mode":'||to_json(c->>'processing_mode')::text||
    ',"supplied_body":'||supplied_semantic||'}';
  actual_request_hash := encode(sha256(convert_to(semantic,'UTF8')),'hex');
  if actual_request_hash is distinct from c->>'request_hash' then raise exception 'INVALID_CAPTURE: request hash' using errcode='22023'; end if;

  if c->>'type'='url' then
    -- URL normalization is performed by the server's WHATWG-based parser.
    -- No fetching/redirect resolution here. Reject unsupported normalized shape.
    if jsonb_typeof(c->'url_norm') is distinct from 'string' or char_length(c->>'url_norm')>8192
        or char_length(c->>'content')>8192 or c->>'url_norm' !~ '^https?://[^/@[:space:]?#]+(/[^#[:space:]]*)?$'
        or c->>'content' !~* '^https?://' then
      raise exception 'INVALID_CAPTURE: URL' using errcode='22023';
    end if;
    if (c->>'identity_state'='pending_resolution') is distinct from
        (c->>'url_norm' ~ '^https?://(xhslink\.com|www\.xhslink\.com|xhslink\.cn|t\.cn|url\.cn)(:[0-9]+)?/') then
      raise exception 'INVALID_CAPTURE: identity state' using errcode='22023';
    end if;
    alias_kind := 'url'; alias_version := 'url-conservative-v1';
    v_alias_hash := encode(sha256(convert_to(c->>'url_norm','UTF8')),'hex');
  else
    if c->'url_norm' is distinct from 'null'::jsonb or c->>'identity_state'<>'resolved' then
      raise exception 'INVALID_CAPTURE: text identity' using errcode='22023';
    end if;
    -- Exact UTF8 raw-body identity; titles never arbitrate identity.
    alias_kind := 'body'; alias_version := 'body-exact-v1';
    v_alias_hash := actual_body_hash;
  end if;

  insert into public.knowledge_capture_account(user_id,capture_epoch) values(p_user,1) on conflict(user_id) do nothing;
  select capture_epoch,legacy_capture_enabled into account_epoch,legacy_enabled from public.knowledge_capture_account where user_id=p_user for update;
  -- Held until COMMIT, including replay and every compatibility write. Erase
  -- must acquire this SAME row lock before deleting data/incrementing epoch.
  if p_origin_kind='legacy_unknown' and not legacy_enabled then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_CAPTURE_DISABLED');
  end if;
  if account_epoch<>(c->>'capture_epoch')::bigint then
    return jsonb_build_object('ok',false,'status',409,'code','CAPTURE_EPOCH_CHANGED');
  end if;
  select * into old_receipt from public.knowledge_capture_receipt
    where user_id=p_user and client_event_uuid=(c->>'client_event_uuid')::uuid;
  if found then
    if old_receipt.request_hash=actual_request_hash and old_receipt.hash_version=c->>'hash_version' and old_receipt.origin_kind=p_origin_kind then
      return old_receipt.result;
    end if;
    return jsonb_build_object('ok',false,'status',409,'code','IDEMPOTENCY_CONFLICT','receipt_id',old_receipt.id);
  end if;

  select i.* into item from public.knowledge_identity_alias a join public.content_item i on i.user_id=a.user_id and i.id=a.item_id
    where a.user_id=p_user and a.kind=alias_kind and a.alias_hash=v_alias_hash and a.normalization_version=alias_version for update of i;
  duplicate_collection := found;
  -- Preflight both new and aliased identities BEFORE any post-lookup writes.
  -- The account lock above still fences epoch and receipt replay. Never attach
  -- an arbitrary legacy row, and never reveal which user's pointer was invalid.
  source_url := coalesce(item.url_norm,c->>'url_norm','/knowledge/reader?item='||item.id::text);
  saved_id := item.saved_url_id;
  if saved_id is not null then
    perform 1 from public.saved_urls where user_id=p_user and id=saved_id for key share;
    if not found then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
    end if;
  elsif exists(select 1 from public.saved_urls where user_id=p_user
      and (url=source_url or url=c->>'url_norm')) then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
  end if;
  if duplicate_collection then
    if item.identity_state='conflict' then
      return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED');
    end if;
    if item.removed_at is not null and p_origin_kind not in ('manual','discovery_adoption') then
      return jsonb_build_object('ok',false,'status',409,'code','ITEM_REMOVED');
    end if;
  else
    if c->>'type'='url' and exists(select 1 from public.content_item where user_id=p_user and url_norm=c->>'url_norm') then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_IDENTITY_BACKFILL_REQUIRED');
    end if;
    insert into public.content_item(user_id,canonical_id,title_norm,url_norm,channel,identity_signal,identity_version,identity_state)
      values(p_user,gen_random_uuid(),left(case when c->>'type'='url' then c->>'url_norm' else c->>'content' end,80),
        c->>'url_norm',c->>'channel',alias_kind,'capture-v1',c->>'identity_state') returning * into item;
    insert into public.knowledge_identity_alias(user_id,item_id,kind,alias_hash,normalization_version)
      values(p_user,item.id,alias_kind,v_alias_hash,alias_version);
  end if;
  title := item.title_norm;
  item.canonical_path := coalesce(item.canonical_path,'00-inbox/'||item.canonical_id::text||'.md');
  source_url := coalesce(item.url_norm,'/knowledge/reader?item='||item.id::text);
  revision_id := item.current_revision_id;
  if revision_id is not null then
    select * into current_revision from public.knowledge_content_revision where user_id=p_user and item_id=item.id and id=revision_id;
    extraction_state := current_revision.extraction_state;
    -- A client full_page claim cannot displace a trusted complete original.
    -- Preserve all published extractor output, including partial/failed states.
    -- Only raw capture-unverified candidates may directly replace each other.
    preserve_current := extraction_state='complete' or current_revision.extractor_version<>'capture-unverified-v1';
  end if;
  -- A complete cloud revision does not prove that a local projection exists.
  -- Missing legacy mappings require audited backfill, never a fabricated sync
  -- success or a new unverified queue entry that overwrites the complete body.
  if preserve_current and (saved_id is null or not exists(
      select 1 from public.articles_queue where user_id=p_user and canonical_item_id=item.id)) then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
  end if;
  body_format := coalesce(c#>>'{supplied_body,format}','text');
  if raw_body is not null and not (preserve_current
      and current_revision.body_hash=actual_body_hash and current_revision.body_text=raw_body
      and current_revision.format=body_format) then
    candidate_metadata := jsonb_build_object('claimed_coverage',coalesce(c#>>'{supplied_body,coverage}','unknown'),
      'capture_method',c->>'channel','original_title',title,'content_kind','unverified');
    -- A -> B -> A reuses the original immutable candidate only when bytes,
    -- representation, provenance AND trust state match. Never relabel a prior
    -- unknown/selection capture or reuse trusted output as unverified input.
    select r.id into candidate_revision_id from public.knowledge_content_revision r
      where r.user_id=p_user and r.item_id=item.id and r.body_hash=actual_body_hash
        and r.body_text=raw_body and r.format=body_format and r.extraction_state='partial'
        and r.extractor_version='capture-unverified-v1' and r.source_metadata=candidate_metadata
      order by r.created_at,r.id limit 1;
    if candidate_revision_id is null then
      insert into public.knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
        values(p_user,item.id,raw_body,actual_body_hash,body_format,'partial','capture-unverified-v1',candidate_metadata)
        returning id into candidate_revision_id;
    end if;
    if not preserve_current then
      body_changed := candidate_revision_id is distinct from revision_id;
      revision_id := candidate_revision_id;
      extraction_state := 'partial';
    end if;
  end if;
  update public.content_item set canonical_path=item.canonical_path,current_revision_id=revision_id,
    content_hash=case when body_changed then actual_body_hash else content_hash end,
    row_version=row_version+case when duplicate_collection and body_changed then 1 else 0 end,
    removed_at=null,last_seen_at=now() where user_id=p_user and id=item.id returning * into item;

  insert into public.knowledge_capture_receipt(id,user_id,item_id,client_event_uuid,request_hash,hash_version,
    captured_at,capture_timezone,local_date,origin_kind,result)
    values(receipt_id,p_user,item.id,(c->>'client_event_uuid')::uuid,actual_request_hash,c->>'hash_version',
      effective_time,c->>'effective_timezone',frozen_date,p_origin_kind,'{}');
  if item.identity_state='pending_resolution' then first_collection := null;
  elsif p_origin_kind in ('manual','discovery_adoption') then
    insert into public.knowledge_collection_event(user_id,item_id,receipt_id,local_date)
      values(p_user,item.id,receipt_id,frozen_date) on conflict(user_id,item_id) do nothing returning id into event_id;
    first_collection := event_id is not null;
  end if;

  -- Real compatibility projection. Never rewrite an existing saved_urls body or
  -- a synced queue row. Only a changed CURRENT raw revision appends a waiting
  -- version; candidates behind a complete current revision never project.
  if saved_id is null then
    v_fence_permit:=knowledge_fence_private.permit(p_user,'saved_urls','INSERT',null,jsonb_build_object('user_id',p_user,'url',source_url,'title',title,'obsidian_path',item.canonical_path,'content','Unverified capture; extraction pending.','source_type',c->>'type','channel',c->>'channel','tags','[]'::jsonb));
    insert into public.saved_urls(user_id,url,title,obsidian_path,content,source_type,channel,tags)
      values(p_user,source_url,title,item.canonical_path,'Unverified capture; extraction pending.',c->>'type',c->>'channel','{}') returning id into saved_id;
    perform knowledge_fence_private.finish(v_fence_permit);
    update public.content_item set saved_url_id=saved_id where user_id=p_user and id=item.id;
  end if;
  placeholder := E'---\nid: '||to_json(saved_id::text)::text||E'\ncanonical_id: '||to_json(item.canonical_id::text)::text||
    E'\nsource: '||to_json(source_url)::text||E'\ncanonical_path: '||to_json(item.canonical_path)::text||
    E'\ncontent_kind: "unverified"\n---\n\n[Source](<'||replace(replace(replace(source_url,'<','%3C'),'>','%3E'),E'\\','%5C')||
    E'>)\n\nUnverified capture. Full-page extraction has not been verified.\n';
  select id,status into queue_id,queue_status from public.articles_queue
    where user_id=p_user and canonical_item_id=item.id order by canonical_row_version desc limit 1;
  if not preserve_current and (not duplicate_collection or body_changed or queue_id is null) then
    v_fence_permit:=knowledge_fence_private.permit(p_user,'articles_queue','INSERT',null,jsonb_build_object('user_id',p_user,'title',title,'content',placeholder,'folder','00-inbox','filename',item.canonical_id::text||'.md','source_url',source_url,'status','waiting_for_body','tags','[]'::jsonb,'input_type',case when c->>'type'='url' then 'article' else 'note_clip' end,'channel',c->>'channel','canonical_item_id',item.id,'canonical_revision_id',revision_id,'canonical_row_version',item.row_version,'available_after',now()+interval '30 seconds'));
    insert into public.articles_queue(user_id,title,content,folder,filename,source_url,status,tags,input_type,channel,
      canonical_item_id,canonical_revision_id,canonical_row_version,available_after)
      values(p_user,title,placeholder,'00-inbox',item.canonical_id::text||'.md',source_url,'waiting_for_body','{}',
        case when c->>'type'='url' then 'article' else 'note_clip' end,c->>'channel',item.id,revision_id,item.row_version,now()+interval '30 seconds')
      returning id,status into queue_id,queue_status;
    perform knowledge_fence_private.finish(v_fence_permit);
  end if;
  if item.identity_state='pending_resolution' then
    insert into public.knowledge_job(user_id,item_id,kind,dedupe_key,payload)
      values(p_user,item.id,'resolve_identity','resolve_identity:'||item.id::text,
        jsonb_build_object('receipt_id',receipt_id,'capture_epoch',account_epoch,
          'revision_id',revision_id,'candidate_revision_id',candidate_revision_id)) on conflict(user_id,dedupe_key) do nothing;
  end if;
  if not preserve_current or candidate_revision_id is not null then
    insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
      values(p_user,item.id,coalesce(candidate_revision_id,revision_id),'extract',
        'extract:'||item.id::text||':'||coalesce(candidate_revision_id::text,revision_id::text,'link-only'),
        jsonb_build_object('receipt_id',receipt_id,'capture_epoch',account_epoch,
          'revision_id',revision_id,'candidate_revision_id',candidate_revision_id)) on conflict(user_id,dedupe_key) do nothing;
  end if;
  -- No score job: a trusted extractor must first create a verified revision.
  v_result := jsonb_build_object('ok',true,'status',case when duplicate_collection then 'duplicate' else 'queued' end,
    'title',title,'folder','00-inbox','tags','[]'::jsonb,'obsidian_path',item.canonical_path,
    'canonical',jsonb_build_object('content_item_id',item.id,'canonical_id',item.canonical_id,'id',saved_id,
      'revision_id',revision_id,'candidate_revision_id',candidate_revision_id,
      'source_url',source_url,'canonical_path',item.canonical_path,'obsidian_path',item.canonical_path,
      'deep_link_candidates',jsonb_build_object('web_reader','/knowledge/reader?item='||item.id::text,'source_url',item.url_norm,'obsidian_path',item.canonical_path)),
    'materialization',jsonb_build_object('status',case when duplicate_collection then 'duplicate' else 'queued' end,
      'sync_status',case when queue_status='synced' then 'already_exists'
        when queue_status in ('pending','processing','waiting_for_body') then 'pending_sync'
        when queue_status='failed' then 'failed' else 'blocked' end,
      'queue_state',queue_status,'queue_id',queue_id,'pending_queue_id',queue_id),
    'capture',jsonb_build_object('receipt_id',receipt_id,'durable',true,'first_manual_collection',first_collection,
      'local_date',frozen_date,'timezone_source',c->>'timezone_source','time_corrected',c->'time_corrected'),
    'processing',jsonb_build_object('identity_state',item.identity_state,'extraction_state',extraction_state,
      'candidate_extraction_state',case when candidate_revision_id is not null then 'partial' else null end,'scoring','not_requested'), 'reader_link','/knowledge/reader?item='||item.id::text);
  update public.knowledge_capture_receipt set result=v_result where user_id=p_user and id=receipt_id;
  return v_result;
end $$;

create or replace function public.knowledge_capture_legacy(p_user uuid,p_capture jsonb,p_options jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  v_fence_permit uuid; v_fence_row uuid;
  c jsonb:=p_capture; opts jsonb:=p_options; strategy text; ext jsonb; supplied_title text;
  epoch bigint; enabled boolean; item public.content_item; saved public.saved_urls;
  queue public.articles_queue; v_result jsonb; duplicate_status text; behavior text;
  alias_kind text; alias_version text; v_alias_hash text; external_hit boolean:=false;
  existed boolean:=false; refresh_job uuid; receipt_id uuid; candidate_id uuid;
begin
  if p_user is null or jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(opts) is distinct from 'object'
    or octet_length(opts::text)>16384 or coalesce(c->>'type','') not in ('url','text')
    or jsonb_typeof(c->'content') is distinct from 'string' or btrim(c->>'content')=''
    or jsonb_typeof(c->'capture_epoch') is distinct from 'number'
    or coalesce(c->>'capture_epoch','') !~ '^(0|[1-9][0-9]{0,15})$'
    or c->>'intent' is distinct from 'import' or c->>'processing_mode' is distinct from 'async'
    or coalesce(c->>'client_event_uuid','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'INVALID_LEGACY_CAPTURE' using errcode='22023';
  end if;
  strategy:=opts->>'strategy'; ext:=opts->'external'; supplied_title:=opts->>'title';
  if strategy is null or strategy not in ('auto','skip','ask','overwrite')
    or (opts->'title' is not null and opts->'title'<>'null' and jsonb_typeof(opts->'title')<>'string')
    or length(supplied_title)>1024
    or (ext is not null and ext<>'null' and (jsonb_typeof(ext)<>'object'
      or jsonb_typeof(ext->'id') is distinct from 'string' or length(ext->>'id') not between 1 and 1024)) then
    raise exception 'INVALID_LEGACY_OPTIONS' using errcode='22023';
  end if;
  insert into public.knowledge_capture_account(user_id,capture_epoch) values(p_user,1) on conflict do nothing;
  select capture_epoch,legacy_capture_enabled into epoch,enabled from public.knowledge_capture_account where user_id=p_user for update;
  if not enabled then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_CAPTURE_DISABLED'); end if;
  if epoch<>(c->>'capture_epoch')::bigint then return jsonb_build_object('ok',false,'status',409,'code','CAPTURE_EPOCH_CHANGED'); end if;

  -- External identity has always taken precedence over URL/strategy in the old
  -- service. Keep that behavior, under the same owner lock as capture.
  if ext->>'id' is not null then
    select * into saved from public.saved_urls where user_id=p_user and channel=c->>'channel' and external_id=ext->>'id' for update;
    external_hit:=found;
    if external_hit then
      if (select count(*) from public.content_item where user_id=p_user and saved_url_id=saved.id)>1 then
        return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED');
      end if;
      select * into item from public.content_item where user_id=p_user and saved_url_id=saved.id for update;
      if not found then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED'); end if;
      if item.canonical_path is null or not exists(select 1 from public.knowledge_identity_alias where user_id=p_user and item_id=item.id) then
        return jsonb_build_object('ok',false,'status',409,'code','LEGACY_IDENTITY_BACKFILL_REQUIRED');
      end if;
    end if;
  end if;
  if not external_hit then
    alias_kind:=case when c->>'type'='url' then 'url' else 'body' end;
    alias_version:=case when alias_kind='url' then 'url-conservative-v1' else 'body-exact-v1' end;
    v_alias_hash:=encode(sha256(convert_to(case when alias_kind='url' then c->>'url_norm' else c->>'content' end,'UTF8')),'hex');
    select i.* into item from public.knowledge_identity_alias a join public.content_item i on i.user_id=a.user_id and i.id=a.item_id
      where a.user_id=p_user and a.kind=alias_kind and a.normalization_version=alias_version and a.alias_hash=v_alias_hash for update of i;
    if item.id is not null then
      select * into saved from public.saved_urls where user_id=p_user and id=item.saved_url_id for update;
      if not found then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED'); end if;
    elsif c->>'type'='url' and exists(select 1 from public.saved_urls where user_id=p_user and (url=c->>'content' or url=c->>'url_norm')) then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
    end if;
  end if;
  existed:=item.id is not null;
  if existed then
    if item.identity_state='conflict' then return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED'); end if;
    if item.removed_at is not null then return jsonb_build_object('ok',false,'status',409,'code','ITEM_REMOVED'); end if;
  end if;

  if existed and (external_hit or strategy<>'overwrite' or c->>'type'='text') then
    duplicate_status:=case when not external_hit and c->>'type'='url' and strategy='skip' then 'duplicate_skipped'
      when not external_hit and c->>'type'='url' and strategy='ask' then 'duplicate_needs_decision' else 'duplicate' end;
    behavior:=case duplicate_status when 'duplicate_skipped' then 'skipped' when 'duplicate_needs_decision' then 'needs_decision' else 'reuse_existing' end;
    -- Restoring legacy archive visibility does not remove or recreate identity.
    -- Skip and ask do not mutate an existing article, revision, queue or event.
    if duplicate_status='duplicate' and not external_hit and saved.archived_at is not null then
      v_fence_permit:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',saved.id,jsonb_build_object('archived_at',null));
    update public.saved_urls set archived_at=null where user_id=p_user and id=saved.id;
    perform knowledge_fence_private.finish(v_fence_permit);
    end if;
    select * into queue from public.articles_queue where user_id=p_user and canonical_item_id=item.id order by canonical_row_version desc limit 1;
    return jsonb_build_object('ok',true,'status',duplicate_status,'title',saved.title,'folder','',
      'tags',coalesce(to_jsonb(saved.tags),'[]'),'obsidian_path',item.canonical_path,
      'canonical',jsonb_build_object('id',saved.id,'content_item_id',item.id,'canonical_id',item.canonical_id,
        'canonical_key',null,'identity_signal',item.identity_signal,'source_asset_id',null,'source_url',saved.url,
        'canonical_path',item.canonical_path,'obsidian_path',item.canonical_path,'saved_at',saved.created_at,'external_id',saved.external_id,
        'deep_link_candidates',jsonb_build_object('web_reader','/knowledge/reader?item='||item.id::text,'source_url',item.url_norm,'obsidian_path',item.canonical_path)),
      'materialization',jsonb_build_object('status',duplicate_status,'queue_id',queue.id,'queue_state',queue.status,
        'sync_status',case when queue.status='synced' then 'already_exists' when queue.status in ('pending','processing','waiting_for_body') then 'pending_sync'
          when queue.status='failed' then 'failed' else 'unknown' end),
      'lifecycle',jsonb_build_object('corpus_state',coalesce(saved.corpus_state,'pending'),'action_state',coalesce(saved.action_state,'pending'),'review_status','pending'),
      'duplicate',jsonb_build_object('behavior',behavior,'existing_id',saved.id,'existing_obsidian_path',item.canonical_path,'saved_at',saved.created_at)
        || case when duplicate_status='duplicate_needs_decision' then jsonb_build_object('existing_title',saved.title,'existing_url',saved.url,'suggested_actions',jsonb_build_array('overwrite','skip')) else '{}'::jsonb end,
      'reader_link','/knowledge/reader?item='||item.id::text);
  end if;

  -- One authority: delegate hash, identity, receipt, unverified body and queue
  -- creation to the existing normalized capture transaction. No old writer.
  v_result:=public.knowledge_capture(p_user,c,'legacy_unknown');
  if v_result->>'ok' is distinct from 'true' then return v_result; end if;
  select * into item from public.content_item where user_id=p_user and id=(v_result#>>'{canonical,content_item_id}')::uuid;
  select * into saved from public.saved_urls where user_id=p_user and id=item.saved_url_id;
  receipt_id:=(v_result#>>'{capture,receipt_id}')::uuid;
  candidate_id:=(v_result#>>'{canonical,candidate_revision_id}')::uuid;
  if not existed then
    -- Preserve client title as a display hint only. It does not upgrade body trust.
    v_fence_permit:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',saved.id,jsonb_build_object('title',coalesce(nullif(supplied_title,''),saved.title),'external_id',ext->>'id','source_path',ext->>'source_path','source_name',ext->>'source_name','imported_at',(ext->>'imported_at')::timestamptz));
    update public.saved_urls set title=coalesce(nullif(supplied_title,''),title),external_id=ext->>'id',
      source_path=ext->>'source_path',source_name=ext->>'source_name',imported_at=(ext->>'imported_at')::timestamptz
      where user_id=p_user and id=saved.id returning * into saved;
    perform knowledge_fence_private.finish(v_fence_permit);
    update public.content_item set title_norm=saved.title where user_id=p_user and id=item.id;
    -- Preserve the full existing multi-row update semantics, one permit per row.
    for v_fence_row in select id from public.articles_queue where user_id=p_user and canonical_item_id=item.id and status='waiting_for_body' for update loop
      v_fence_permit:=knowledge_fence_private.permit(p_user,'articles_queue','UPDATE',v_fence_row,jsonb_build_object('title',saved.title));
      update public.articles_queue set title=saved.title where user_id=p_user and id=v_fence_row;
      perform knowledge_fence_private.finish(v_fence_permit);
    end loop;
    insert into public.source_asset(user_id,content_item_id,kind,uri,byte_hash,metadata)
      values(p_user,item.id,case when c->>'type'='url' then 'url' else 'text' end,item.url_norm,c->>'body_hash',
        jsonb_build_object('origin_kind','legacy_unknown','capture_method','legacy-adapter','client_title',supplied_title,'external',ext)) on conflict do nothing;
  end if;
  if existed and strategy='overwrite' then
    v_fence_permit:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',saved.id,jsonb_build_object('archived_at',null));
    update public.saved_urls set archived_at=null where user_id=p_user and id=saved.id;
    perform knowledge_fence_private.finish(v_fence_permit);
    -- Even bodyless refresh invalidates fetches claimed before this request.
    -- Otherwise a stale leased fetch could satisfy a newly requested refresh.
    update public.content_item set row_version=row_version+1 where user_id=p_user and id=item.id returning * into item;
    -- Explicit overwrite requests refresh; immutable original and canonical ID
    -- remain intact. Reuse active work; never reopen a terminal job or lease.
    select id into refresh_job from public.knowledge_job where user_id=p_user and item_id=item.id and kind='extract'
      and state in ('ready','retry_wait') and payload->>'capture_epoch'=epoch::text order by created_at,id limit 1;
    if refresh_job is null then
      insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
        values(p_user,item.id,coalesce(candidate_id,item.current_revision_id),'extract','legacy-refresh:'||receipt_id::text,
          jsonb_build_object('receipt_id',receipt_id,'capture_epoch',epoch,'revision_id',item.current_revision_id,'candidate_revision_id',candidate_id)) returning id into refresh_job;
    end if;
    v_result:=v_result||jsonb_build_object('status','queued','overwrite',jsonb_build_object('applied',false,'state','refresh_queued',
      'next_attempt_at',(select next_run_at from public.knowledge_job where user_id=p_user and id=refresh_job)));
  end if;
  v_result:=v_result||jsonb_build_object('title',saved.title,'duplicate',null,
    'lifecycle',jsonb_build_object('corpus_state',coalesce(saved.corpus_state,'pending'),'action_state',coalesce(saved.action_state,'pending'),'review_status','pending'));
  v_result:=jsonb_set(v_result,'{canonical}',((v_result->'canonical')-'revision_id'-'candidate_revision_id')||jsonb_build_object(
    'canonical_key',null,'identity_signal',item.identity_signal,'source_asset_id',null,'saved_at',saved.created_at,'external_id',saved.external_id));
  v_result:=jsonb_set(v_result,'{materialization,status}',v_result->'status');
  -- Preserve the core receipt verbatim. Compatibility display fields are a
  -- response projection, not a rewrite of canonical capture/replay evidence.
  return v_result;
end $$;

create or replace function public.knowledge_materialization_ack(p_user uuid,p_epoch bigint,p_device uuid,p_item uuid,p_snapshot_token text,p_document_hash text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  v_fence_permit uuid; v_fence_row uuid; s jsonb; i public.content_item; queue_id uuid; q public.articles_queue;
begin
  if p_device is null then raise exception 'MATERIALIZATION_DEVICE_REQUIRED' using errcode='22023'; end if;
  s:=public.knowledge_materialization_snapshot(p_user,p_epoch,p_item);
  if p_snapshot_token is distinct from s->>'snapshot_token' or p_document_hash is distinct from s->>'document_hash' then
    raise exception 'MATERIALIZATION_SNAPSHOT_CHANGED' using errcode='P0002'; end if;
  select * into strict i from public.content_item where user_id=p_user and id=p_item;
  -- New synced rows cannot be consumed by the legacy pending-only writer.
  -- Existing unverified queue history and all capture receipts remain intact.
  v_fence_permit:=knowledge_fence_private.permit(p_user,'articles_queue','INSERT',null,jsonb_build_object('user_id',p_user,'title',coalesce(i.title_norm,'Untitled'),'content',s->>'markdown','folder',case when strpos(i.canonical_path,'/')=0 then '.' else regexp_replace(i.canonical_path,'/[^/]+$','') end,'filename',regexp_replace(i.canonical_path,'^.*/',''),'source_url',i.url_norm,'status','synced','tags','[]'::jsonb,'input_type','article','channel',coalesce(i.channel,'web'),'canonical_item_id',i.id,'canonical_revision_id',i.current_revision_id,'canonical_row_version',i.row_version,'available_after',now(),'synced_at',now()));
    insert into public.articles_queue(user_id,title,content,folder,filename,source_url,status,tags,input_type,channel,
    canonical_item_id,canonical_revision_id,canonical_row_version,available_after,synced_at)
    values(p_user,coalesce(i.title_norm,'Untitled'),s->>'markdown',
      case when strpos(i.canonical_path,'/')=0 then '.' else regexp_replace(i.canonical_path,'/[^/]+$','') end,
      regexp_replace(i.canonical_path,'^.*/',''),i.url_norm,'synced','{}','article',coalesce(i.channel,'web'),
      i.id,i.current_revision_id,i.row_version,now(),now())
    on conflict(user_id,canonical_item_id,canonical_row_version) where canonical_item_id is not null do nothing
    returning id into queue_id;
    perform knowledge_fence_private.finish(v_fence_permit);
  if queue_id is null then
    select * into q from public.articles_queue where user_id=p_user and canonical_item_id=p_item and canonical_row_version=i.row_version for update;
    if q.canonical_revision_id is distinct from i.current_revision_id or q.status<>'synced' or q.content is distinct from s->>'markdown' then
      raise exception 'MATERIALIZATION_QUEUE_CONFLICT' using errcode='P0002'; end if;
    queue_id:=q.id;
  end if;
  insert into public.knowledge_materialization_receipt(user_id,device_id,item_id,revision_id,capture_epoch,row_version,canonical_path,snapshot_token,document_hash)
    values(p_user,p_device,p_item,i.current_revision_id,p_epoch,i.row_version,i.canonical_path,p_snapshot_token,p_document_hash)
    on conflict(user_id,device_id,item_id) do update set revision_id=excluded.revision_id,capture_epoch=excluded.capture_epoch,
      row_version=excluded.row_version,canonical_path=excluded.canonical_path,snapshot_token=excluded.snapshot_token,
      document_hash=excluded.document_hash,verified_at=now();
  return jsonb_build_object('status','verified_at_ack','queue_id',queue_id,'device_id',p_device,'revision_id',i.current_revision_id);
end $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA knowledge_fence_private FROM PUBLIC,anon,authenticated,service_role;
-- No policy inserted. Activation is a distinct owner operation after every
-- producer, derived writer, host and legacy queue has been reconciled.
COMMIT;
