-- Immutable derived translations. No import, activation, legacy write or queue work.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE TABLE IF NOT EXISTS public.knowledge_translation_artifact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  body_hash text NOT NULL CHECK(body_hash ~ '^[0-9a-f]{64}$'),
  capture_epoch bigint NOT NULL CHECK(capture_epoch>=0),
  target_language text NOT NULL CHECK(target_language IN ('en','zh')),
  recipe_version text NOT NULL CHECK(length(recipe_version) BETWEEN 1 AND 100),
  provider text NOT NULL CHECK(length(provider) BETWEEN 1 AND 100),
  model text NOT NULL CHECK(length(model) BETWEEN 1 AND 100),
  prompt_hash text NOT NULL CHECK(prompt_hash ~ '^[0-9a-f]{64}$'),
  bilingual_body text NOT NULL CHECK(octet_length(bilingual_body) BETWEEN 1 AND 1048576),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,item_id,revision_id,target_language,recipe_version),
  FOREIGN KEY(user_id,item_id) REFERENCES public.content_item(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY(user_id,item_id,revision_id) REFERENCES public.knowledge_content_revision(user_id,item_id,id) ON DELETE CASCADE
);
ALTER TABLE public.knowledge_translation_artifact ENABLE ROW LEVEL SECURITY;
-- All reads/writes go through source-bound, internal RPCs. No browser DML.
REVOKE ALL ON public.knowledge_translation_artifact FROM PUBLIC,anon,authenticated,service_role;

CREATE SCHEMA IF NOT EXISTS knowledge_translation_private;
REVOKE ALL ON SCHEMA knowledge_translation_private FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION knowledge_translation_private.immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'TRANSLATION_ARTIFACT_IMMUTABLE'; END $$;
CREATE OR REPLACE TRIGGER knowledge_translation_immutable BEFORE UPDATE ON public.knowledge_translation_artifact
  FOR EACH ROW EXECUTE FUNCTION knowledge_translation_private.immutable();
CREATE OR REPLACE TRIGGER knowledge_translation_no_truncate BEFORE TRUNCATE ON public.knowledge_translation_artifact
  FOR EACH STATEMENT EXECUTE FUNCTION knowledge_translation_private.immutable();
ALTER TABLE public.knowledge_translation_artifact ENABLE ALWAYS TRIGGER knowledge_translation_immutable;
ALTER TABLE public.knowledge_translation_artifact ENABLE ALWAYS TRIGGER knowledge_translation_no_truncate;

-- Invoker helper inherits only the enclosing RPC owner's privileges. The lock
-- order matches import/capture: account -> original saved row -> canonical item.
-- No fence permit is needed: neither legacy projection is ever mutated.
CREATE OR REPLACE FUNCTION knowledge_translation_private.source(p_user uuid,p_saved_id uuid,p_exclusive boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog SET timezone='UTC' SET lock_timeout='2s' AS $$
DECLARE epoch bigint; s public.saved_urls; i public.content_item;
  m public.knowledge_legacy_import; r public.knowledge_content_revision;
BEGIN
  IF p_user IS NULL OR p_saved_id IS NULL THEN RAISE EXCEPTION 'TRANSLATION_INVALID_INPUT' USING ERRCODE='22023'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'TRANSLATION_READ_COMMITTED_REQUIRED' USING ERRCODE='0A000'; END IF;
  IF p_exclusive THEN
    SELECT capture_epoch INTO epoch FROM public.knowledge_capture_account WHERE user_id=p_user FOR UPDATE;
  ELSE
    SELECT capture_epoch INTO epoch FROM public.knowledge_capture_account WHERE user_id=p_user FOR SHARE;
  END IF;
  -- Do not create account state during preflight.
  IF p_exclusive THEN
    SELECT * INTO s FROM public.saved_urls WHERE user_id=p_user AND id=p_saved_id FOR UPDATE;
  ELSE
    SELECT * INTO s FROM public.saved_urls WHERE user_id=p_user AND id=p_saved_id FOR SHARE;
  END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','TRANSLATION_NOT_FOUND'); END IF;
  SELECT * INTO m FROM public.knowledge_legacy_import WHERE user_id=p_user AND saved_url_id=p_saved_id;
  IF NOT FOUND OR epoch IS NULL THEN RETURN jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); END IF;
  IF p_exclusive THEN
    SELECT * INTO i FROM public.content_item WHERE user_id=p_user AND id=m.item_id FOR UPDATE;
  ELSE
    SELECT * INTO i FROM public.content_item WHERE user_id=p_user AND id=m.item_id FOR SHARE;
  END IF;
  IF NOT FOUND OR i.removed_at IS NOT NULL OR i.saved_url_id IS DISTINCT FROM s.id THEN
    RETURN jsonb_build_object('ok',false,'code','TRANSLATION_SOURCE_CONFLICT'); END IF;
  SELECT * INTO r FROM public.knowledge_content_revision WHERE user_id=p_user AND item_id=i.id AND id=i.current_revision_id;
  IF NOT FOUND OR r.body_text IS DISTINCT FROM s.content OR r.body_hash IS DISTINCT FROM encode(sha256(convert_to(s.content,'UTF8')),'hex') THEN
    RETURN jsonb_build_object('ok',false,'code','TRANSLATION_SOURCE_CONFLICT'); END IF;
  RETURN jsonb_build_object('ok',true,'item_id',i.id,'revision_id',r.id,'body_hash',r.body_hash,
    'capture_epoch',epoch,'body',r.body_text,'original',to_jsonb(s));
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_translation_preflight(p_user uuid,p_saved_id uuid,p_recipe text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' SET lock_timeout='2s' AS $$
DECLARE source jsonb; artifacts jsonb;
BEGIN
  IF p_recipe IS NULL OR length(p_recipe) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'TRANSLATION_INVALID_INPUT' USING ERRCODE='22023'; END IF;
  source:=knowledge_translation_private.source(p_user,p_saved_id,false);
  IF NOT (source->>'ok')::boolean THEN RETURN source; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.target_language),'[]'::jsonb) INTO artifacts
    FROM public.knowledge_translation_artifact a WHERE a.user_id=p_user AND a.item_id=(source->>'item_id')::uuid
      AND a.revision_id=(source->>'revision_id')::uuid AND a.body_hash=source->>'body_hash'
      AND a.recipe_version=p_recipe;
  RETURN source || jsonb_build_object('artifacts',artifacts);
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_translation_publish(
  p_user uuid,p_saved_id uuid,p_item_id uuid,p_revision_id uuid,p_body_hash text,p_capture_epoch bigint,
  p_target text,p_recipe text,p_provider text,p_model text,p_prompt_hash text,p_body text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' SET lock_timeout='2s' AS $$
DECLARE source jsonb; artifact public.knowledge_translation_artifact;
BEGIN
  IF p_item_id IS NULL OR p_revision_id IS NULL OR p_body_hash IS NULL OR p_capture_epoch IS NULL
    OR p_body_hash !~ '^[0-9a-f]{64}$' OR p_capture_epoch<0
    OR p_target IS NULL OR p_target NOT IN ('en','zh')
    OR p_recipe IS NULL OR length(p_recipe) NOT BETWEEN 1 AND 100
    OR p_provider IS NULL OR length(p_provider) NOT BETWEEN 1 AND 100
    OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
    OR p_prompt_hash IS NULL OR p_prompt_hash !~ '^[0-9a-f]{64}$'
    OR p_body IS NULL OR octet_length(p_body) NOT BETWEEN 1 AND 1048576 THEN
    RAISE EXCEPTION 'TRANSLATION_INVALID_INPUT' USING ERRCODE='22023'; END IF;
  source:=knowledge_translation_private.source(p_user,p_saved_id,true);
  IF NOT (source->>'ok')::boolean THEN RETURN source; END IF;
  -- Recheck the SAME pin after paid work, even when an artifact already exists.
  IF (source->>'item_id')::uuid IS DISTINCT FROM p_item_id
    OR (source->>'revision_id')::uuid IS DISTINCT FROM p_revision_id
    OR source->>'body_hash' IS DISTINCT FROM p_body_hash
    OR (source->>'capture_epoch')::bigint IS DISTINCT FROM p_capture_epoch THEN
    RETURN jsonb_build_object('ok',false,'code','TRANSLATION_SOURCE_CONFLICT'); END IF;
  INSERT INTO public.knowledge_translation_artifact(user_id,item_id,revision_id,body_hash,capture_epoch,
    target_language,recipe_version,provider,model,prompt_hash,bilingual_body)
    VALUES(p_user,p_item_id,p_revision_id,p_body_hash,p_capture_epoch,p_target,p_recipe,p_provider,p_model,p_prompt_hash,p_body)
    ON CONFLICT(user_id,item_id,revision_id,target_language,recipe_version) DO NOTHING;
  SELECT * INTO artifact FROM public.knowledge_translation_artifact WHERE user_id=p_user AND item_id=p_item_id
    AND revision_id=p_revision_id AND target_language=p_target AND recipe_version=p_recipe;
  IF artifact.body_hash IS DISTINCT FROM p_body_hash THEN
    RETURN jsonb_build_object('ok',false,'code','TRANSLATION_SOURCE_CONFLICT'); END IF;
  IF artifact.provider IS DISTINCT FROM p_provider OR artifact.model IS DISTINCT FROM p_model
    OR artifact.prompt_hash IS DISTINCT FROM p_prompt_hash THEN
    RETURN jsonb_build_object('ok',false,'code','TRANSLATION_METADATA_CONFLICT'); END IF;
  RETURN jsonb_build_object('ok',true,'artifact',to_jsonb(artifact));
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA knowledge_translation_private FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.knowledge_translation_preflight(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_translation_publish(uuid,uuid,uuid,uuid,text,bigint,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_translation_preflight(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_translation_publish(uuid,uuid,uuid,uuid,text,bigint,text,text,text,text,text,text) TO service_role;
COMMIT;
