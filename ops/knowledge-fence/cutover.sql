-- Legacy write fence cutover (knowledge loop item 6). ONE transaction that reconciles the account
-- and activates the fence, so no write can re-break the activation gates in between.
--   rehearsal (default, always rolls back):  psql -X -qAt -v plan="$(cat plan.json)" -f cutover.sql
--   apply (irreversible fence activation):    psql -X -qAt -v plan="$(cat plan.json)" -v apply=1 -f cutover.sql
-- Run as the migration owner (production: SET ROLE postgres first). Under the fence lock it
-- re-derives every set from plan.sql and refuses on any difference, then:
--   1. deletes owner-approved duplicate saves (full row kept in knowledge_legacy_cutover_receipt),
--   2. deletes the reviewed legacy queue rows that block activation (full rows kept as receipts),
--   3. re-baselines fingerprints whose only drift is the additive bridge columns or Reader read
--      state (previous and new hash kept as receipts),
--   4. activates the fence and proves a direct legacy write is refused.
\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply 0
\endif
BEGIN;
SET LOCAL timezone = 'UTC';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SELECT set_config('knowledge_cutover.plan', :'plan', true) \gset x_
DO $cutover$
DECLARE
  p jsonb := current_setting('knowledge_cutover.plan')::jsonb;
  u uuid := (p->>'user')::uuid;
  e bigint := (p->>'epoch')::bigint;
  s public.saved_urls;
  q public.articles_queue;
  d jsonb;
  fk record;
  n bigint;
  planned uuid[];
  actual uuid[];
  summary jsonb;
BEGIN
  IF p->>'version' IS DISTINCT FROM 'knowledge-fence-cutover-v1' OR u IS NULL OR e IS NULL THEN
    RAISE EXCEPTION 'CUTOVER_PLAN_INVALID'; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'CUTOVER_READ_COMMITTED_REQUIRED'; END IF;
  IF (p->>'already_active')::boolean OR EXISTS (SELECT 1 FROM jsonb_each(p->'blockers') b WHERE jsonb_array_length(b.value) > 0) THEN
    RAISE EXCEPTION 'CUTOVER_PLAN_HAS_BLOCKERS: %', p->'blockers'; END IF;

  -- Same lock order as the fence's activation guard: account row, then the exclusive fence lock.
  -- Every legacy saved_urls/articles_queue write takes that lock shared, so none can interleave.
  PERFORM 1 FROM public.knowledge_capture_account WHERE user_id = u AND capture_epoch = e FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CUTOVER_EPOCH_CHANGED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-write-fence:' || u::text, 0));
  IF EXISTS (SELECT 1 FROM public.knowledge_legacy_write_policies WHERE user_id = u) THEN
    RAISE EXCEPTION 'CUTOVER_ALREADY_ACTIVE'; END IF;

  -- Re-derive the fingerprint classes (same rules as plan.sql) now that nothing can change.
  CREATE TEMP TABLE cutover_fp ON COMMIT DROP AS
    SELECT m.saved_url_id AS id, m.source_hash AS previous_hash,
      encode(sha256(convert_to(to_jsonb(r)::text, 'UTF8')), 'hex') AS whole,
      CASE
        WHEN m.source_hash = encode(sha256(convert_to(to_jsonb(r)::text, 'UTF8')), 'hex') THEN 'same'
        WHEN m.source_hash = encode(sha256(convert_to((to_jsonb(r) - 'bridge_revision' - 'bridge_withdrawn_at')::text, 'UTF8')), 'hex')
          AND coalesce((to_jsonb(r)->>'bridge_revision')::bigint, 0) = 0 AND to_jsonb(r)->>'bridge_withdrawn_at' IS NULL THEN 'bridge'
        WHEN to_jsonb(r)->>'read_at' IS NOT NULL AND to_jsonb(r)->>'bridge_withdrawn_at' IS NULL
          AND m.source_hash = encode(sha256(convert_to(((to_jsonb(r) - 'bridge_revision' - 'bridge_withdrawn_at') || '{"read_at":null}')::text, 'UTF8')), 'hex') THEN 'read'
        ELSE 'unexpected' END AS class
    FROM public.knowledge_legacy_import m
    JOIN public.saved_urls r ON r.id = m.saved_url_id AND r.user_id = m.user_id
    WHERE m.user_id = u;
  IF EXISTS (SELECT 1 FROM cutover_fp WHERE class = 'unexpected') THEN
    RAISE EXCEPTION 'CUTOVER_UNEXPECTED_DRIFT: %', (SELECT array_agg(id ORDER BY id) FROM cutover_fp WHERE class = 'unexpected'); END IF;
  planned := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(p->'rebaseline_bridge') x ORDER BY 1);
  actual := ARRAY(SELECT id FROM cutover_fp WHERE class = 'bridge' ORDER BY 1);
  IF planned IS DISTINCT FROM actual THEN RAISE EXCEPTION 'CUTOVER_PLAN_MISMATCH: rebaseline_bridge'; END IF;
  -- Read-state rows are pinned to the reviewed current row (hash), not just the drift class.
  IF (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'hash', whole) ORDER BY id), '[]') FROM cutover_fp WHERE class = 'read')
     IS DISTINCT FROM p->'rebaseline_read' THEN
    RAISE EXCEPTION 'CUTOVER_PLAN_MISMATCH: rebaseline_read'; END IF;

  -- 1. Owner-approved duplicate saves: unchanged since review, never mapped, unreferenced, twin imported.
  FOR d IN SELECT * FROM jsonb_array_elements(p->'duplicates') LOOP
    SELECT * INTO s FROM public.saved_urls WHERE user_id = u AND id = (d->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR encode(sha256(convert_to(to_jsonb(s)::text, 'UTF8')), 'hex') IS DISTINCT FROM d->>'hash' THEN
      RAISE EXCEPTION 'CUTOVER_DUPLICATE_CHANGED: %', d->>'id'; END IF;
    IF EXISTS (SELECT 1 FROM public.content_item WHERE saved_url_id = s.id)
       OR EXISTS (SELECT 1 FROM public.knowledge_legacy_import WHERE saved_url_id = s.id)
       OR NOT EXISTS (SELECT 1 FROM public.saved_urls t JOIN public.knowledge_legacy_import tm ON tm.user_id = t.user_id AND tm.saved_url_id = t.id
         WHERE t.user_id = u AND t.id = (d->>'twin')::uuid AND t.id <> s.id
           AND regexp_replace(t.url, '[?#].*$', '') = regexp_replace(s.url, '[?#].*$', '')) THEN
      RAISE EXCEPTION 'CUTOVER_DUPLICATE_INVALID: %', s.id; END IF;
    -- Every foreign key into saved_urls (from the catalog, so new ones are covered) must be empty.
    FOR fk IN
      SELECT c.conrelid::regclass AS rel, a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid
        AND a.attnum = c.conkey[array_position(c.confkey, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.saved_urls'::regclass AND attname = 'id'))]
      WHERE c.contype = 'f' AND c.confrelid = 'public.saved_urls'::regclass
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.rel, fk.col) INTO n USING s.id;
      IF n > 0 THEN RAISE EXCEPTION 'CUTOVER_DUPLICATE_REFERENCED: % via %.%', s.id, fk.rel, fk.col; END IF;
    END LOOP;
    INSERT INTO public.knowledge_legacy_cutover_receipt(user_id, subject, subject_id, action, deleted_row)
      VALUES (u, 'saved_urls', s.id, 'delete_duplicate_save', to_jsonb(s));
    DELETE FROM public.saved_urls WHERE user_id = u AND id = s.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION 'CUTOVER_DUPLICATE_DELETE_FAILED: %', s.id; END IF;
  END LOOP;

  -- 2. Legacy queue rows blocking activation: exactly the planned set, all without a canonical item.
  planned := ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(p->'queue') x ORDER BY 1);
  actual := ARRAY(SELECT id FROM public.articles_queue WHERE user_id = u
    AND (status IN ('pending','processing','failed') OR (status = 'waiting_for_body' AND canonical_item_id IS NULL)) ORDER BY 1);
  IF planned IS DISTINCT FROM actual THEN RAISE EXCEPTION 'CUTOVER_PLAN_MISMATCH: queue'; END IF;
  FOR q IN SELECT * FROM public.articles_queue WHERE user_id = u AND id = ANY(planned) ORDER BY id FOR UPDATE LOOP
    IF q.canonical_item_id IS NOT NULL OR q.status NOT IN ('pending','failed') THEN
      RAISE EXCEPTION 'CUTOVER_QUEUE_ROW_INVALID: %', q.id; END IF;
    -- Pinned to the reviewed row: a retry or edit since the plan is not the approved deletion.
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'queue') x WHERE (x->>'id')::uuid = q.id
        AND x->>'hash' = encode(sha256(convert_to(to_jsonb(q)::text, 'UTF8')), 'hex')) THEN
      RAISE EXCEPTION 'CUTOVER_QUEUE_ROW_CHANGED: %', q.id; END IF;
    INSERT INTO public.knowledge_legacy_cutover_receipt(user_id, subject, subject_id, action, deleted_row)
      VALUES (u, 'articles_queue', q.id, 'delete_legacy_queue', to_jsonb(q));
  END LOOP;
  DELETE FROM public.articles_queue WHERE user_id = u AND id = ANY(planned);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> coalesce(array_length(planned, 1), 0) THEN RAISE EXCEPTION 'CUTOVER_QUEUE_DELETE_FAILED'; END IF;

  -- 3. Re-baseline fingerprints, keeping the previous hash.
  INSERT INTO public.knowledge_legacy_cutover_receipt(user_id, subject, subject_id, action, previous_hash, new_hash)
    SELECT u, 'saved_urls', id, CASE class WHEN 'bridge' THEN 'rebaseline_bridge_columns' ELSE 'rebaseline_read_state' END, previous_hash, whole
    FROM cutover_fp WHERE class IN ('bridge', 'read');
  UPDATE public.knowledge_legacy_import m SET source_hash = f.whole
    FROM cutover_fp f WHERE m.user_id = u AND m.saved_url_id = f.id AND f.class IN ('bridge', 'read');

  -- 4. Activate. The policy guard re-checks import completeness, fingerprints and the queue itself.
  PERFORM public.activate_knowledge_legacy_write_fence(u, e);
  IF NOT EXISTS (SELECT 1 FROM public.knowledge_legacy_write_policies WHERE user_id = u AND activated_capture_epoch = e) THEN
    RAISE EXCEPTION 'CUTOVER_ACTIVATION_MISSING'; END IF;
  BEGIN
    UPDATE public.saved_urls SET title = title WHERE user_id = u AND id = (SELECT id FROM cutover_fp ORDER BY id LIMIT 1);
    RAISE EXCEPTION 'CUTOVER_FENCE_NOT_ENFORCING';
  EXCEPTION WHEN SQLSTATE 'PAK01' THEN NULL;
  END;

  summary := jsonb_build_object('user', u, 'epoch', e,
    'deleted_duplicates', jsonb_array_length(p->'duplicates'),
    'deleted_queue', coalesce(array_length(planned, 1), 0),
    'rebaselined_bridge', (SELECT count(*) FROM cutover_fp WHERE class = 'bridge'),
    'rebaselined_read', (SELECT count(*) FROM cutover_fp WHERE class = 'read'),
    'unchanged', (SELECT count(*) FROM cutover_fp WHERE class = 'same'),
    'fence_active', true);
  PERFORM set_config('knowledge_cutover.summary', summary::text, true);
END $cutover$;
SELECT current_setting('knowledge_cutover.summary');
\if :apply
COMMIT;
\echo CUTOVER_COMMITTED
\else
ROLLBACK;
\echo CUTOVER_REHEARSED_ROLLED_BACK
\endif
