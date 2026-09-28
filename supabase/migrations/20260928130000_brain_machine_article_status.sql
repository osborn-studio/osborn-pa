-- Reader list badges (Reader redesign 2026-09-28). Service-only, read-only.
-- For up to 100 of the owner's saved articles, the latest machine job's state and, only when
-- `load` would show its result (live job, pins equal to the current source), the analysis's
-- conclusion and eight dimension values. No summary, claims or other result text leaves here.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regclass('public.knowledge_capture_account') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_STATUS_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.brain_machine_article_status(p_user uuid, p_saved_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE out jsonb;
BEGIN
  IF p_user IS NULL OR p_saved_ids IS NULL OR cardinality(p_saved_ids) > 100 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  WITH latest AS (
    SELECT DISTINCT ON (j.saved_id) j.*
    FROM brain_machine_private.job j
    WHERE j.user_id=p_user AND j.saved_id=ANY(p_saved_ids)
    ORDER BY j.saved_id, j.authorized_at DESC, j.id DESC
  ), current_pins AS (
    SELECT l.id AS job_id,
      (SELECT jsonb_build_object('saved_id',s.id,'workspace_id',to_jsonb(i)->'workspace_id','item_id',i.id,
          'revision_id',r.id,'body_hash',r.body_hash,'capture_epoch',a.capture_epoch)
        FROM public.saved_urls s
        JOIN public.content_item i ON i.user_id=p_user AND i.saved_url_id=s.id AND i.removed_at IS NULL
        JOIN public.knowledge_content_revision r ON r.user_id=p_user AND r.item_id=i.id AND r.id=i.current_revision_id
        JOIN public.knowledge_capture_account a ON a.user_id=p_user
        WHERE s.user_id=p_user AND s.id=l.saved_id
          AND (SELECT count(*) FROM public.content_item c WHERE c.user_id=p_user AND c.saved_url_id=s.id AND c.removed_at IS NULL)=1
      ) AS pins
    FROM latest l
  ), shaped AS (
    SELECT l.saved_id,
      CASE WHEN l.revoked_at IS NOT NULL OR l.state='revoked' THEN 'revoked'
           WHEN l.state IN ('held','failed') THEN l.state
           WHEN c.pins IS DISTINCT FROM l.pins THEN 'stale'
           ELSE l.state END AS state,
      r.payload
    FROM latest l JOIN current_pins c ON c.job_id=l.id
    LEFT JOIN brain_machine_private.result r ON r.job_id=l.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'saved_id',saved_id,'state',state,
      'conclusion',CASE WHEN state='published' THEN payload->'conclusion' ELSE 'null'::jsonb END,
      'values',CASE WHEN state='published' THEN
        (SELECT coalesce(jsonb_agg(d->'value' ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(payload->'dimensions') WITH ORDINALITY AS e(d,n))
        ELSE 'null'::jsonb END)
    ORDER BY saved_id), '[]'::jsonb)
  INTO out FROM shaped;
  RETURN out;
END $$;

REVOKE ALL ON FUNCTION public.brain_machine_article_status(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.brain_machine_article_status(uuid,uuid[]) TO service_role;
COMMIT;
