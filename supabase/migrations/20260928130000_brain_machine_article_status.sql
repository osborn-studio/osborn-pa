-- Reader list badges (Reader redesign 2026-09-28). Service-only; writes nothing.
-- For up to 100 of the owner's saved articles, the latest machine job's state and, only when
-- `load` would show its result (live job, pins equal to the current source), the analysis's
-- conclusion and eight dimension values. No summary, claims or other result text leaves here.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regprocedure('brain_machine_private.source(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_STATUS_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.brain_machine_article_status(p_user uuid, p_saved_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE
  l brain_machine_private.job; src jsonb; st text; payload jsonb; rows jsonb := '[]'::jsonb;
BEGIN
  IF p_user IS NULL OR p_saved_ids IS NULL OR cardinality(p_saved_ids) > 100 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  -- The same owner serialization as brain_machine_access, taken before reading jobs, so a
  -- concurrent revoke or enqueue is either fully visible or not yet started.
  PERFORM 1 FROM public.knowledge_capture_account WHERE user_id=p_user FOR UPDATE;
  FOR l IN
    SELECT DISTINCT ON (j.saved_id) j.*
    FROM brain_machine_private.job j
    WHERE j.user_id=p_user AND j.saved_id=ANY(p_saved_ids)
    ORDER BY j.saved_id, j.authorized_at DESC, j.id DESC
  LOOP
    payload := NULL;
    IF l.revoked_at IS NOT NULL OR l.state='revoked' THEN st := 'revoked';
    ELSIF l.state IN ('held','failed') THEN st := l.state;
    -- load turns expired unclaimed work into held; project the same without writing.
    ELSIF l.state='pending' AND l.expires_at<=clock_timestamp() THEN st := 'held';
    ELSE
      -- Exactly the source validity `load` applies: identity, import mapping, legacy body,
      -- revision hash, size and pins. Anything it would reject shows no score.
      src := brain_machine_private.source(p_user, l.saved_id);
      IF (src->>'ok') IS DISTINCT FROM 'true' OR src->'pins' IS DISTINCT FROM l.pins THEN st := 'stale';
      ELSE
        st := l.state;
        IF st='published' THEN SELECT r.payload INTO payload FROM brain_machine_private.result r WHERE r.job_id=l.id; END IF;
      END IF;
    END IF;
    rows := rows || jsonb_build_array(jsonb_build_object(
      'saved_id', l.saved_id, 'state', st,
      'conclusion', CASE WHEN payload IS NULL THEN 'null'::jsonb ELSE payload->'conclusion' END,
      'values', CASE WHEN payload IS NULL THEN 'null'::jsonb ELSE
        (SELECT coalesce(jsonb_agg(d->'value' ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(payload->'dimensions') WITH ORDINALITY AS e(d,n)) END));
  END LOOP;
  RETURN rows;
END $$;

REVOKE ALL ON FUNCTION public.brain_machine_article_status(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.brain_machine_article_status(uuid,uuid[]) TO service_role;
COMMIT;
