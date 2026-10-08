-- Before/after reading labels for calibration (knowledge loop item 9). Owner labels per saved
-- article: a before-reading judgement (immutable once given, optionally blind to Brain's verdict)
-- and an after-reading outcome (editable). Each label snapshots the Brain verdict visible at that
-- moment (same visibility as the Reader badges). Service-only; no article text is stored here.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.brain_machine_article_status(uuid,uuid[])') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_OUTCOME_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.knowledge_reading_outcome (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  saved_id uuid NOT NULL REFERENCES public.saved_urls(id) ON DELETE CASCADE,
  before_label text CHECK (before_label IN ('worth_reading', 'skim', 'skip')),
  before_blind boolean,
  before_verdict jsonb CHECK (before_verdict IS NULL OR jsonb_typeof(before_verdict) = 'object'),
  before_at timestamptz,
  after_label text CHECK (after_label IN ('useful', 'neutral', 'not_useful')),
  after_flags text[] NOT NULL DEFAULT '{}' CHECK (after_flags <@ ARRAY['changed_view', 'action_taken']::text[]),
  after_verdict jsonb CHECK (after_verdict IS NULL OR jsonb_typeof(after_verdict) = 'object'),
  after_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, saved_id),
  CHECK ((before_label IS NULL) = (before_at IS NULL) AND (before_label IS NULL) = (before_blind IS NULL)),
  CHECK ((after_label IS NULL) = (after_at IS NULL)),
  CHECK (after_label IS NOT NULL OR after_flags = '{}')
);
ALTER TABLE public.knowledge_reading_outcome ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_reading_outcome FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.knowledge_reading_outcome(p_user uuid, p_action text, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_saved uuid;
  v_row public.knowledge_reading_outcome;
  v_verdict jsonb;
  v_flags text[];
BEGIN
  IF p_user IS NULL OR p_action NOT IN ('get', 'before', 'after', 'list') OR jsonb_typeof(coalesce(p_input, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  IF p_action = 'list' THEN
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
        'saved_id', o.saved_id, 'before_label', o.before_label, 'before_blind', o.before_blind, 'before_verdict', o.before_verdict,
        'before_at', o.before_at, 'after_label', o.after_label, 'after_flags', to_jsonb(o.after_flags), 'after_verdict', o.after_verdict,
        'after_at', o.after_at) ORDER BY coalesce(o.after_at, o.before_at) DESC)
      FROM (SELECT * FROM public.knowledge_reading_outcome WHERE user_id = p_user
            ORDER BY coalesce(after_at, before_at) DESC LIMIT 500) o), '[]'::jsonb);
  END IF;
  BEGIN
    v_saved := (p_input->>'saved_id')::uuid;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END;
  IF v_saved IS NULL OR NOT EXISTS (SELECT 1 FROM public.saved_urls WHERE user_id = p_user AND id = v_saved) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF p_action <> 'get' THEN
    -- The verdict the Reader would show right now (badge visibility rules), without text.
    SELECT x INTO v_verdict FROM jsonb_array_elements(public.brain_machine_article_status(p_user, ARRAY[v_saved])) x LIMIT 1;
    IF v_verdict IS NOT NULL THEN v_verdict := v_verdict - 'saved_id'; END IF;
  END IF;
  IF p_action = 'before' THEN
    IF (p_input->>'label') IS NULL OR (p_input->>'label') NOT IN ('worth_reading', 'skim', 'skip')
       OR jsonb_typeof(p_input->'blind') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
    END IF;
    INSERT INTO public.knowledge_reading_outcome AS o (user_id, saved_id, before_label, before_blind, before_verdict, before_at)
      VALUES (p_user, v_saved, p_input->>'label', (p_input->>'blind')::boolean, v_verdict, now())
    ON CONFLICT (user_id, saved_id) DO UPDATE
      SET before_label = EXCLUDED.before_label, before_blind = EXCLUDED.before_blind,
          before_verdict = EXCLUDED.before_verdict, before_at = EXCLUDED.before_at
      WHERE o.before_label IS NULL AND o.after_label IS NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'OUTCOME_BEFORE_IMMUTABLE'); END IF;
  ELSIF p_action = 'after' THEN
    IF (p_input->>'label') IS NULL OR (p_input->>'label') NOT IN ('useful', 'neutral', 'not_useful')
       OR jsonb_typeof(coalesce(p_input->'flags', '[]'::jsonb)) <> 'array' THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
    END IF;
    SELECT coalesce(array_agg(DISTINCT f ORDER BY f), '{}') INTO v_flags FROM jsonb_array_elements_text(coalesce(p_input->'flags', '[]'::jsonb)) f;
    IF NOT v_flags <@ ARRAY['changed_view', 'action_taken']::text[] THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
    INSERT INTO public.knowledge_reading_outcome AS o (user_id, saved_id, after_label, after_flags, after_verdict, after_at)
      VALUES (p_user, v_saved, p_input->>'label', v_flags, v_verdict, now())
    ON CONFLICT (user_id, saved_id) DO UPDATE
      SET after_label = EXCLUDED.after_label, after_flags = EXCLUDED.after_flags,
          after_verdict = EXCLUDED.after_verdict, after_at = EXCLUDED.after_at;
  END IF;
  SELECT * INTO v_row FROM public.knowledge_reading_outcome WHERE user_id = p_user AND saved_id = v_saved;
  RETURN jsonb_build_object('ok', true,
    'outcome', CASE WHEN v_row.saved_id IS NULL THEN NULL ELSE jsonb_build_object(
      'before_label', v_row.before_label, 'before_blind', v_row.before_blind, 'before_at', v_row.before_at,
      'after_label', v_row.after_label, 'after_flags', to_jsonb(v_row.after_flags), 'after_at', v_row.after_at) END,
    'counts', (SELECT jsonb_build_object(
      'before', count(*) FILTER (WHERE before_label IS NOT NULL),
      'after', count(*) FILTER (WHERE after_label IS NOT NULL),
      'paired_blind', count(*) FILTER (WHERE before_label IS NOT NULL AND after_label IS NOT NULL AND before_blind))
      FROM public.knowledge_reading_outcome WHERE user_id = p_user));
END $$;
REVOKE ALL ON FUNCTION public.knowledge_reading_outcome(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_reading_outcome(uuid, text, jsonb) TO service_role;
COMMIT;
