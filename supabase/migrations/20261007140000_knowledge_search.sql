-- Knowledge search over title, visible Brain analysis and body (knowledge loop item 5, 2026-10-07).
-- Service-only and read-only. Literal, case-insensitive substring matching (suits Chinese); LIKE
-- wildcards in the query are escaped. Brain analysis text (summary, topics) is searchable only
-- while `load` and the Reader badges would show it: latest job, published, not revoked, source
-- valid and pins unchanged. Returns ranked saved ids with matched fields and a short plain-text
-- snippet; callers apply their own filters (archive, tags, workspace) to these ids.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regprocedure('brain_machine_private.source(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_SEARCH_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_search(p_user uuid, p_query text, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE q text; pat text; rows jsonb;
BEGIN
  q := btrim(p_query);
  IF p_user IS NULL OR q IS NULL OR length(q) = 0 OR length(q) > 200 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  WITH latest AS (
    SELECT DISTINCT ON (j.saved_id) j.id, j.saved_id, j.state, j.revoked_at, j.pins
    FROM brain_machine_private.job j WHERE j.user_id = p_user
    ORDER BY j.saved_id, j.authorized_at DESC, j.id DESC
  ), analysis AS (
    SELECT l.saved_id, r.payload, l.pins
    FROM latest l JOIN brain_machine_private.result r ON r.job_id = l.id
    WHERE l.state = 'published' AND l.revoked_at IS NULL
      AND ((r.payload->>'summary') ILIKE pat ESCAPE '\'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(r.payload->'topics', '[]'::jsonb)) t WHERE t ILIKE pat ESCAPE '\'))
  ), visible AS (
    -- Exactly the validity `load` applies; checked only for analyses that matched.
    SELECT a.saved_id, a.payload
    FROM analysis a CROSS JOIN LATERAL (SELECT brain_machine_private.source(p_user, a.saved_id) AS src) v
    WHERE (v.src->>'ok') = 'true' AND v.src->'pins' = a.pins
  ), hits AS (
    SELECT s.id, s.created_at, s.summary, s.content, v.payload,
      coalesce(s.title, '') ILIKE pat ESCAPE '\' AS in_title,
      v.saved_id IS NOT NULL AS in_analysis,
      (coalesce(s.summary, '') ILIKE pat ESCAPE '\' OR coalesce(s.content, '') ILIKE pat ESCAPE '\') AS in_body
    FROM public.saved_urls s LEFT JOIN visible v ON v.saved_id = s.id
    WHERE s.user_id = p_user
  ), ranked AS (
    SELECT h.*,
      CASE WHEN in_title THEN 3 WHEN in_analysis THEN 2 ELSE 1 END AS rank,
      in_title::int + in_analysis::int + in_body::int AS fields_count,
      CASE
        WHEN in_body THEN CASE WHEN coalesce(h.content, '') ILIKE pat ESCAPE '\' THEN h.content ELSE h.summary END
        WHEN in_analysis THEN CASE WHEN (h.payload->>'summary') ILIKE pat ESCAPE '\' THEN h.payload->>'summary'
          ELSE (SELECT t FROM jsonb_array_elements_text(h.payload->'topics') t WHERE t ILIKE pat ESCAPE '\' LIMIT 1) END
      END AS snippet_source
    FROM hits h WHERE in_title OR in_analysis OR in_body
    ORDER BY rank DESC, fields_count DESC, h.created_at DESC NULLS LAST, h.id
    LIMIT p_limit
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'saved_id', r.id,
      'rank', r.rank,
      'fields', to_jsonb(array_remove(ARRAY[CASE WHEN r.in_title THEN 'title' END, CASE WHEN r.in_analysis THEN 'analysis' END,
        CASE WHEN r.in_body THEN 'body' END], NULL)),
      'snippet', CASE WHEN r.snippet_source IS NULL THEN NULL ELSE btrim(regexp_replace(substring(r.snippet_source
        FROM greatest(1, strpos(lower(r.snippet_source), lower(q)) - 60) FOR length(q) + 120), '\s+', ' ', 'g')) END)
    ORDER BY r.rank DESC, r.fields_count DESC, r.created_at DESC NULLS LAST, r.id), '[]'::jsonb)
  INTO rows FROM ranked r;
  RETURN rows;
END $$;

REVOKE ALL ON FUNCTION public.knowledge_search(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_search(uuid,text,integer) TO service_role;
COMMIT;
