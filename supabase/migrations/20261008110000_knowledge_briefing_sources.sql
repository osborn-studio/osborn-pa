-- Briefing sources (knowledge loop item 7, PR B). Service-only and read-only. For up to 50 of the
-- owner's saved articles, returns what the briefing may summarize:
--   analysis_summary / conclusion: the Brain analysis exactly while `load` and the Reader badges
--     would show it (latest job, published, not revoked, source valid, pins unchanged), and only
--     when machine analysis is enabled;
--   body_excerpt: the first 600 characters (whitespace collapsed) of the body the Reader serves.
-- Visibility and body selection mirror knowledge_search (20261007140000); keep them in step.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regprocedure('brain_machine_private.source(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_BRIEFING_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_briefing_sources(p_user uuid, p_saved uuid[], p_machine boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE rows jsonb;
BEGIN
  IF p_user IS NULL OR p_saved IS NULL OR cardinality(p_saved) > 50 OR array_position(p_saved, NULL) IS NOT NULL OR p_machine IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  -- Same owner serialization as knowledge_search / brain_machine_article_status.
  PERFORM 1 FROM public.knowledge_capture_account WHERE user_id = p_user FOR UPDATE;
  WITH wanted AS (
    SELECT DISTINCT w.id FROM unnest(p_saved) AS w(id)
  ), latest AS (
    SELECT DISTINCT ON (j.saved_id) j.id, j.saved_id, j.state, j.revoked_at, j.pins
    FROM brain_machine_private.job j WHERE j.user_id = p_user AND j.saved_id IN (SELECT id FROM wanted)
    ORDER BY j.saved_id, j.authorized_at DESC, j.id DESC
  ), visible AS (
    SELECT l.saved_id, r.payload
    FROM latest l JOIN brain_machine_private.result r ON r.job_id = l.id
    CROSS JOIN LATERAL (SELECT brain_machine_private.source(p_user, l.saved_id) AS src) v
    WHERE p_machine AND l.state = 'published' AND l.revoked_at IS NULL AND (v.src->>'ok') = 'true' AND v.src->'pins' = l.pins
  ), docs AS (
    SELECT s.id,
      CASE WHEN NOT p_machine THEN s.content
        WHEN b.item_id IS NOT NULL AND b.revision_id IS NOT NULL AND b.capture_epoch IS NOT NULL
        AND b.body_hash = encode(sha256(convert_to(b.body_text, 'UTF8')), 'hex')
        AND (b.imported_item IS NULL OR (b.imported_item = b.item_id AND b.body_text IS NOT DISTINCT FROM s.content))
        THEN b.body_text
        WHEN EXISTS (SELECT 1 FROM public.knowledge_legacy_import li WHERE li.user_id = p_user AND li.saved_url_id = s.id) THEN s.content
      END AS content
    FROM public.saved_urls s
    LEFT JOIN LATERAL (
      SELECT i.id AS item_id, r.id AS revision_id, r.body_text, r.body_hash, a.capture_epoch, l.item_id AS imported_item
      FROM (SELECT ci.* FROM public.content_item ci WHERE ci.user_id = p_user AND ci.saved_url_id = s.id AND ci.removed_at IS NULL) i
      LEFT JOIN public.knowledge_content_revision r ON r.user_id = p_user AND r.item_id = i.id AND r.id = i.current_revision_id
      LEFT JOIN public.knowledge_capture_account a ON a.user_id = p_user
      LEFT JOIN public.knowledge_legacy_import l ON l.user_id = p_user AND l.saved_url_id = s.id
      WHERE (SELECT count(*) FROM public.content_item c2 WHERE c2.user_id = p_user AND c2.saved_url_id = s.id AND c2.removed_at IS NULL) = 1
    ) b ON true
    WHERE s.user_id = p_user AND s.id IN (SELECT id FROM wanted)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'saved_id', d.id,
      'analysis_summary', CASE WHEN jsonb_typeof(v.payload->'summary') = 'string' THEN left(v.payload->>'summary', 600) END,
      'conclusion', CASE WHEN jsonb_typeof(v.payload->'conclusion') = 'string' THEN left(v.payload->>'conclusion', 40) END,
      'body_excerpt', nullif(left(btrim(regexp_replace(left(coalesce(d.content, ''), 2400), '\s+', ' ', 'g')), 600), ''))
    ORDER BY d.id), '[]'::jsonb)
  INTO rows FROM docs d LEFT JOIN visible v ON v.saved_id = d.id;
  RETURN rows;
END $$;

REVOKE ALL ON FUNCTION public.knowledge_briefing_sources(uuid, uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_briefing_sources(uuid, uuid[], boolean) TO service_role;
COMMIT;
