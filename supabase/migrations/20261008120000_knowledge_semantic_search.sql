-- Semantic Reader search (knowledge loop item 7, PR B). Service-only and read-only. Nearest grains
-- (current revision of a non-removed article) to a 1024-dimensional query embedding, one hit per
-- saved article (its closest grain as the snippet), within a cosine distance. The Reader list
-- filters and the exclusion of keyword hits apply before the limit, with the same semantics as
-- knowledge_search (20261007140000).
BEGIN;
CREATE OR REPLACE FUNCTION public.knowledge_semantic_search(p_user uuid, p_embedding text, p_limit integer,
  p_max_distance real, p_filters jsonb DEFAULT '{}'::jsonb, p_exclude uuid[] DEFAULT '{}'::uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.vector; rows jsonb; f_status text; f_folder text; f_tag text; f_corpus text; f_action text;
BEGIN
  IF p_user IS NULL OR p_embedding IS NULL OR length(p_embedding) > 40000 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
    OR p_max_distance IS NULL OR p_max_distance NOT BETWEEN 0 AND 2 OR p_exclude IS NULL OR cardinality(p_exclude) > 500
    OR jsonb_typeof(coalesce(p_filters, '{}'::jsonb)) IS DISTINCT FROM 'object'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(coalesce(p_filters, '{}'::jsonb)) k
      WHERE k NOT IN ('status', 'folder', 'tag', 'corpus_state', 'action_state'))
    OR EXISTS (SELECT 1 FROM jsonb_each(coalesce(p_filters, '{}'::jsonb)) e
      WHERE jsonb_typeof(e.value) NOT IN ('string', 'null') OR length(e.value #>> '{}') > 200) THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  BEGIN
    v := p_embedding::public.vector;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END;
  IF public.vector_dims(v) <> 1024 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  f_status := p_filters->>'status'; f_folder := p_filters->>'folder'; f_tag := p_filters->>'tag';
  f_corpus := p_filters->>'corpus_state'; f_action := p_filters->>'action_state';
  IF f_status IS NOT NULL AND f_status NOT IN ('archived', 'unread', 'read', 'starred') THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  WITH nearest AS (
    SELECT DISTINCT ON (s.id) s.id, (g.embedding OPERATOR(public.<=>) v)::real AS distance, g.text
    FROM public.grain g
    JOIN public.content_item c ON c.id = g.content_item_id AND c.user_id = p_user
    JOIN public.saved_urls s ON s.id = c.saved_url_id AND s.user_id = p_user
    WHERE g.user_id = p_user AND g.embedding IS NOT NULL AND c.removed_at IS NULL AND g.revision_id = c.current_revision_id
      AND (g.embedding OPERATOR(public.<=>) v) <= p_max_distance
      AND NOT (s.id = ANY(p_exclude))
      AND (CASE WHEN f_status = 'archived' THEN s.archived_at IS NOT NULL ELSE s.archived_at IS NULL END)
      AND (f_status IS DISTINCT FROM 'unread' OR s.read_at IS NULL)
      AND (f_status IS DISTINCT FROM 'read' OR s.read_at IS NOT NULL)
      AND (f_status IS DISTINCT FROM 'starred' OR s.starred_at IS NOT NULL)
      AND (f_folder IS NULL OR s.obsidian_path LIKE replace(replace(replace(f_folder, '\', '\\'), '%', '\%'), '_', '\_') || '/%' ESCAPE '\')
      AND (f_tag IS NULL OR f_tag = ANY(s.tags))
      AND (f_corpus IS NULL OR s.corpus_state = f_corpus)
      AND (f_action IS NULL OR s.action_state = f_action)
    ORDER BY s.id, g.embedding OPERATOR(public.<=>) v, g.ordinal
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('saved_id', n.id, 'distance', n.distance, 'snippet', left(n.text, 160))
    ORDER BY n.distance, n.id), '[]'::jsonb)
  INTO rows FROM (SELECT * FROM nearest ORDER BY distance, id LIMIT p_limit) n;
  RETURN rows;
END $$;
REVOKE ALL ON FUNCTION public.knowledge_semantic_search(uuid, text, integer, real, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_semantic_search(uuid, text, integer, real, jsonb, uuid[]) TO service_role;
COMMIT;
