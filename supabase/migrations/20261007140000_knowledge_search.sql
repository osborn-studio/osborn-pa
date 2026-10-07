-- Knowledge search over title, visible Brain analysis and body (knowledge loop item 5, 2026-10-07).
-- Service-only and read-only. Literal, case-insensitive substring matching (suits Chinese); LIKE
-- wildcards in the query are escaped. Brain analysis text (summary, topics) is searchable only
-- while `load` and the Reader badges would show it: latest job, published, not revoked, source
-- valid and pins unchanged. Returns ranked saved ids with matched fields and a short plain-text
-- snippet. The Reader list filters (archive/status, folder, tag, lifecycle) are applied here, before
-- the limit, so higher-ranked filtered-out rows never crowd out matches.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regprocedure('brain_machine_private.source(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_SEARCH_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_search(p_user uuid, p_query text, p_limit integer, p_filters jsonb DEFAULT '{}'::jsonb,
  p_machine boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE q text; pat text; rows jsonb; f_status text; f_folder text; f_tag text; f_corpus text; f_action text;
BEGIN
  q := btrim(p_query);
  IF p_user IS NULL OR q IS NULL OR length(q) = 0 OR length(q) > 200 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200
    OR jsonb_typeof(coalesce(p_filters, '{}'::jsonb)) IS DISTINCT FROM 'object'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(coalesce(p_filters, '{}'::jsonb)) k
      WHERE k NOT IN ('status', 'folder', 'tag', 'corpus_state', 'action_state'))
    OR EXISTS (SELECT 1 FROM jsonb_each(coalesce(p_filters, '{}'::jsonb)) e
      WHERE jsonb_typeof(e.value) NOT IN ('string', 'null') OR length(e.value #>> '{}') > 200) THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  f_status := p_filters->>'status'; f_folder := p_filters->>'folder'; f_tag := p_filters->>'tag';
  f_corpus := p_filters->>'corpus_state'; f_action := p_filters->>'action_state';
  IF f_status IS NOT NULL AND f_status NOT IN ('archived', 'unread', 'read', 'starred') THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  -- The same owner serialization as brain_machine_access and brain_machine_article_status, taken
  -- before reading jobs, so a concurrent revoke or enqueue is either fully visible or not started.
  PERFORM 1 FROM public.knowledge_capture_account WHERE user_id = p_user FOR UPDATE;
  WITH latest AS (
    SELECT DISTINCT ON (j.saved_id) j.id, j.saved_id, j.state, j.revoked_at, j.pins
    FROM brain_machine_private.job j WHERE j.user_id = p_user
    ORDER BY j.saved_id, j.authorized_at DESC, j.id DESC
  ), analysis AS (
    SELECT l.saved_id, r.payload, l.pins
    FROM latest l JOIN brain_machine_private.result r ON r.job_id = l.id
    WHERE p_machine AND l.state = 'published' AND l.revoked_at IS NULL
      AND ((r.payload->>'summary') ILIKE pat ESCAPE '\'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(r.payload->'topics', '[]'::jsonb)) t WHERE t ILIKE pat ESCAPE '\'))
  ), visible AS (
    -- Exactly the validity `load` applies; checked only for analyses that matched.
    SELECT a.saved_id, a.payload
    FROM analysis a CROSS JOIN LATERAL (SELECT brain_machine_private.source(p_user, a.saved_id) AS src) v
    WHERE (v.src->>'ok') = 'true' AND v.src->'pins' = a.pins
  ), docs AS (
    -- The body the Reader serves (brain_machine_private.reader_source, set-based): the current
    -- revision only when bound (single live item, intact hash, and for imports equal to the legacy
    -- body); else the legacy saved_urls.content for imported rows; else nothing (canonical_unavailable).
    SELECT s.id, s.created_at, s.title, s.summary,
      -- With machine analysis disabled the Reader serves the legacy saved_urls.content.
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
    WHERE s.user_id = p_user
      -- The Reader list filters, with the same semantics as /api/knowledge-list.
      AND (CASE WHEN f_status = 'archived' THEN s.archived_at IS NOT NULL ELSE s.archived_at IS NULL END)
      AND (f_status IS DISTINCT FROM 'unread' OR s.read_at IS NULL)
      AND (f_status IS DISTINCT FROM 'read' OR s.read_at IS NOT NULL)
      AND (f_status IS DISTINCT FROM 'starred' OR s.starred_at IS NOT NULL)
      AND (f_folder IS NULL OR s.obsidian_path LIKE replace(replace(replace(f_folder, '\', '\\'), '%', '\%'), '_', '\_') || '/%' ESCAPE '\')
      AND (f_tag IS NULL OR f_tag = ANY(s.tags))
      AND (f_corpus IS NULL OR s.corpus_state = f_corpus)
      AND (f_action IS NULL OR s.action_state = f_action)
  ), hits AS (
    SELECT d.id, d.created_at, d.summary, d.content, v.payload,
      coalesce(d.title, '') ILIKE pat ESCAPE '\' AS in_title,
      v.saved_id IS NOT NULL AS in_analysis,
      (coalesce(d.summary, '') ILIKE pat ESCAPE '\' OR coalesce(d.content, '') ILIKE pat ESCAPE '\') AS in_body
    FROM docs d LEFT JOIN visible v ON v.saved_id = d.id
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

REVOKE ALL ON FUNCTION public.knowledge_search(uuid,text,integer,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_search(uuid,text,integer,jsonb,boolean) TO service_role;
COMMIT;
