-- Legacy write fence cutover plan (knowledge loop item 6). READ ONLY; prints one JSON document.
--   psql -X -qAt -v user=<owner uuid> -v duplicates='["<saved id>", ...]' -f plan.sql > plan.json
-- `duplicates` are owner-approved second saves to delete (each must have an imported twin with the
-- same URL up to query/fragment). The plan pins every row cutover.sql may touch; cutover.sql
-- re-derives the same sets under the fence lock and refuses on any difference.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL timezone = 'UTC';
SELECT set_config('knowledge_cutover.user', :'user', true), set_config('knowledge_cutover.duplicates', :'duplicates', true) \gset x_
WITH params AS (
  SELECT current_setting('knowledge_cutover.user')::uuid AS u,
         ARRAY(SELECT jsonb_array_elements_text(current_setting('knowledge_cutover.duplicates')::jsonb))::uuid[] AS dups
), fp AS (
  SELECT m.saved_url_id AS id, m.source_hash, to_jsonb(s) AS j
  FROM params, public.knowledge_legacy_import m
  JOIN public.saved_urls s ON s.id = m.saved_url_id AND s.user_id = m.user_id
  WHERE m.user_id = params.u
), cls AS (
  SELECT id, source_hash, encode(sha256(convert_to(j::text, 'UTF8')), 'hex') AS whole,
    CASE
      WHEN source_hash = encode(sha256(convert_to(j::text, 'UTF8')), 'hex') THEN 'same'
      WHEN source_hash = encode(sha256(convert_to((j - 'bridge_revision' - 'bridge_withdrawn_at')::text, 'UTF8')), 'hex')
        AND coalesce((j->>'bridge_revision')::bigint, 0) = 0 AND j->>'bridge_withdrawn_at' IS NULL THEN 'bridge'
      WHEN j->>'read_at' IS NOT NULL AND j->>'bridge_withdrawn_at' IS NULL
        AND source_hash = encode(sha256(convert_to(((j - 'bridge_revision' - 'bridge_withdrawn_at') || '{"read_at":null}')::text, 'UTF8')), 'hex') THEN 'read'
      ELSE 'unexpected' END AS class
  FROM fp
), dup AS (
  SELECT d AS id, s.id IS NOT NULL AS present,
    EXISTS (SELECT 1 FROM public.content_item i WHERE i.saved_url_id = d)
      OR EXISTS (SELECT 1 FROM public.knowledge_legacy_import m WHERE m.saved_url_id = d) AS mapped,
    encode(sha256(convert_to(to_jsonb(s)::text, 'UTF8')), 'hex') AS hash,
    (SELECT t.id FROM public.saved_urls t JOIN public.knowledge_legacy_import tm ON tm.user_id = t.user_id AND tm.saved_url_id = t.id
      WHERE t.user_id = params.u AND t.id <> d
        AND regexp_replace(t.url, '[?#].*$', '') = regexp_replace(s.url, '[?#].*$', '') ORDER BY t.created_at LIMIT 1) AS twin
  FROM params CROSS JOIN LATERAL unnest(params.dups) d LEFT JOIN public.saved_urls s ON s.id = d AND s.user_id = params.u
), unimported AS (
  SELECT s.id FROM params, public.saved_urls s
  WHERE s.user_id = params.u AND s.id <> ALL(params.dups)
    AND (SELECT count(*) FROM public.content_item i WHERE i.user_id = s.user_id AND i.saved_url_id = s.id) <> 1
), queue AS (
  SELECT q.id, q.status, q.canonical_item_id, encode(sha256(convert_to(to_jsonb(q)::text, 'UTF8')), 'hex') AS hash
  FROM params, public.articles_queue q
  WHERE q.user_id = params.u
    AND (q.status IN ('pending','processing','failed') OR (q.status = 'waiting_for_body' AND q.canonical_item_id IS NULL))
)
SELECT jsonb_build_object(
  'version', 'knowledge-fence-cutover-v1',
  'user', (SELECT u FROM params),
  'epoch', (SELECT capture_epoch FROM params, public.knowledge_capture_account a WHERE a.user_id = params.u),
  'already_active', EXISTS (SELECT 1 FROM params, public.knowledge_legacy_write_policies w WHERE w.user_id = params.u),
  'duplicates', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'hash', hash, 'twin', twin) ORDER BY id) FROM dup WHERE present AND NOT mapped AND twin IS NOT NULL), '[]'),
  'queue', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'hash', hash) ORDER BY id) FROM queue WHERE status IN ('pending','failed') AND canonical_item_id IS NULL), '[]'),
  'rebaseline_bridge', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM cls WHERE class = 'bridge'), '[]'),
  'rebaseline_read', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'hash', whole) ORDER BY id) FROM cls WHERE class = 'read'), '[]'),
  'counts', jsonb_build_object('fingerprint_same', (SELECT count(*) FROM cls WHERE class = 'same')),
  'blockers', jsonb_build_object(
    'unexpected_drift', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM cls WHERE class = 'unexpected'), '[]'),
    'unimported', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM unimported), '[]'),
    'duplicate_invalid', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM dup WHERE NOT present OR mapped OR twin IS NULL), '[]'),
    'queue_other', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM queue WHERE NOT (status IN ('pending','failed') AND canonical_item_id IS NULL)), '[]')));
ROLLBACK;
