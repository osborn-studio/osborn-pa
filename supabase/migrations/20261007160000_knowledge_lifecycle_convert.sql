-- Reader "actionize" lifecycle under the legacy write fence (knowledge loop item 6, 2026-10-07).
-- POST /api/knowledge-actionize (add_to_corpus, create_calendar, create_radar_signal, archive) used to
-- UPDATE saved_urls directly, which an active fence refuses. This service-only command marks the row
-- converted (and corpus-ready for add_to_corpus) through one exact fence permit, with the same owner
-- lock order as knowledge_goal_confirm. Idempotent: an already converted row is left unchanged.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('knowledge_fence_private.permit(uuid,text,text,uuid,jsonb)') IS NULL
    OR to_regprocedure('knowledge_fence_private.finish(uuid)') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_LIFECYCLE_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_lifecycle_convert(p_user uuid, p_saved uuid, p_corpus_ready boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' SET lock_timeout='2s' AS $$
DECLARE s public.saved_urls; stamp timestamptz := now(); permit_id uuid; corpus text;
BEGIN
  IF p_user IS NULL OR p_saved IS NULL OR p_corpus_ready IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'KNOWLEDGE_LIFECYCLE_READ_COMMITTED_REQUIRED';
  END IF;
  -- Owner serialization first (same order as goal confirm and the fence guard).
  PERFORM 1 FROM public.knowledge_capture_account WHERE user_id = p_user FOR UPDATE;
  SELECT * INTO s FROM public.saved_urls WHERE user_id = p_user AND id = p_saved FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  corpus := CASE WHEN p_corpus_ready THEN 'ready' ELSE s.corpus_state END;
  IF s.action_state = 'converted' AND s.corpus_state IS NOT DISTINCT FROM corpus THEN
    RETURN jsonb_build_object('ok', true, 'changed', false, 'action_state', s.action_state,
      'corpus_state', s.corpus_state, 'actionized_at', s.actionized_at);
  END IF;
  permit_id := knowledge_fence_private.permit(p_user, 'saved_urls', 'UPDATE', p_saved,
    jsonb_build_object('action_state', 'converted', 'actionized_at', coalesce(s.actionized_at, stamp), 'corpus_state', corpus));
  UPDATE public.saved_urls SET action_state = 'converted', actionized_at = coalesce(s.actionized_at, stamp), corpus_state = corpus
    WHERE user_id = p_user AND id = p_saved;
  PERFORM knowledge_fence_private.finish(permit_id);
  RETURN jsonb_build_object('ok', true, 'changed', true, 'action_state', 'converted', 'corpus_state', corpus,
    'actionized_at', coalesce(s.actionized_at, stamp));
END $$;

REVOKE ALL ON FUNCTION public.knowledge_lifecycle_convert(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_lifecycle_convert(uuid,uuid,boolean) TO service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA knowledge_fence_private FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
