-- Hardening of knowledge_channel_import after the 2026-10-06 Codex (gpt-6.1-sol) audit of #96:
-- * an old row whose URL is only canonically equivalent (case, default port, fragment, UTM) to the
--   incoming one now needs review instead of a second identity;
-- * duplicates report whether the reused item carries a canonical body ('imported'), so a legacy
--   row without one is never described as imported;
-- * an upper-case URL scheme is accepted (url_norm stays the canonical lower-case form).
-- Service-only; CREATE OR REPLACE keeps grants. Rollback restores 20261006130000.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.knowledge_channel_import(uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_CHANNEL_IMPORT_REQUIRED';
  END IF;
END $$;

-- SQL approximation of capture-contract normalizeCaptureUrl (url-conservative-v1) for legacy rows
-- that predate url_norm: lower-case scheme and host, default port, no fragment, no UTM fields,
-- query otherwise byte-preserved. Unusual encodings may not match (no review, today's behaviour);
-- it never equates URLs whose kept query or path bytes differ.
CREATE OR REPLACE FUNCTION public.knowledge_legacy_url_norm(u text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $f$
DECLARE m text[]; v_scheme text; v_host text; v_query text;
BEGIN
  m := regexp_match(split_part(u,'#',1), '^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#@]+)(/[^?]*)?(\?(.*))?$');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_scheme := lower(m[1]);
  IF v_scheme NOT IN ('http','https') THEN RETURN NULL; END IF;
  v_host := lower(m[2]);
  IF (v_scheme='https' AND v_host LIKE '%:443') OR (v_scheme='http' AND v_host LIKE '%:80') THEN
    v_host := regexp_replace(v_host, ':[0-9]+$', '');
  END IF;
  IF coalesce(m[5],'')<>'' THEN
    SELECT string_agg(p, '&' ORDER BY o) INTO v_query FROM unnest(string_to_array(m[5],'&')) WITH ORDINALITY t(p,o)
      WHERE p !~* '^utm_(source|medium|campaign|term|content|id)=';
  END IF;
  RETURN v_scheme||'://'||v_host||coalesce(m[3],'/')||CASE WHEN coalesce(v_query,'')='' THEN '' ELSE '?'||v_query END;
END $f$;
REVOKE ALL ON FUNCTION public.knowledge_legacy_url_norm(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.knowledge_channel_import(p_user uuid, p_channel text, p_article jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
DECLARE
  a jsonb := p_article;
  v_ext text; v_url text; v_url_norm text; v_title text; v_body text;
  v_source_path text; v_source_name text; v_imported_at timestamptz;
  v_saved_url text; v_source_type text; v_body_hash text; v_tags text[];
  epoch bigint; hit_saved uuid; hit_item uuid; hit_canonical uuid; hit_removed boolean; hit_imported boolean; v_norm_host text;
  saved public.saved_urls; v_permit uuid; applied jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'KNOWLEDGE_CHANNEL_READ_COMMITTED_REQUIRED'; END IF;
  -- IMA keeps its own scoped connector import; every other legacy channel may use this one.
  IF p_user IS NULL OR p_channel IS NULL
    OR p_channel NOT IN ('telegram','wechat','discord','chrome_clipper','safari_clipper','mobile_clip','webhook','manual','feishu')
    OR jsonb_typeof(a) IS DISTINCT FROM 'object'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE k NOT IN
      ('external_id','url','url_norm','title','body','source_path','source_name','imported_at'))
    OR coalesce(jsonb_typeof(a->'external_id'),'null') NOT IN ('null','string')
    OR jsonb_typeof(a->'body') IS DISTINCT FROM 'string'
    OR coalesce(jsonb_typeof(a->'url'),'null') NOT IN ('null','string')
    OR coalesce(jsonb_typeof(a->'url_norm'),'null') NOT IN ('null','string')
    OR coalesce(jsonb_typeof(a->'title'),'null') NOT IN ('null','string')
    OR coalesce(jsonb_typeof(a->'source_path'),'null') NOT IN ('null','string')
    OR coalesce(jsonb_typeof(a->'source_name'),'null') NOT IN ('null','string')
    OR coalesce(jsonb_typeof(a->'imported_at'),'null') NOT IN ('null','string') THEN
    RAISE EXCEPTION 'INVALID_CHANNEL_IMPORT' USING errcode='22023';
  END IF;
  v_ext := a->>'external_id'; v_url := a->>'url'; v_url_norm := a->>'url_norm'; v_title := a->>'title';
  v_body := a->>'body'; v_source_path := a->>'source_path'; v_source_name := a->>'source_name';
  IF (v_ext IS NOT NULL AND v_ext !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$') OR btrim(v_body)=''
    OR (v_url IS NULL) <> (v_url_norm IS NULL)
    OR (v_url IS NOT NULL AND (length(v_url)>8192 OR v_url !~* '^https?://'))
    OR (v_url_norm IS NOT NULL AND (length(v_url_norm)>8192
      OR v_url_norm !~ '^https?://[^/@[:space:]?#]+(/[^#[:space:]]*)?$'))
    OR length(coalesce(v_title,''))>1024
    OR length(coalesce(v_source_path,''))>4096 OR length(coalesce(v_source_name,''))>4096 THEN
    RAISE EXCEPTION 'INVALID_CHANNEL_IMPORT' USING errcode='22023';
  END IF;
  IF a->>'imported_at' IS NOT NULL THEN
    BEGIN
      v_imported_at := (a->>'imported_at')::timestamptz;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_CHANNEL_IMPORT' USING errcode='22023';
    END;
  END IF;

  -- Same account serialization as knowledge_capture / knowledge_legacy_import_apply.
  INSERT INTO public.knowledge_capture_account(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
  SELECT capture_epoch INTO epoch FROM public.knowledge_capture_account WHERE user_id=p_user FOR UPDATE;

  v_tags := ARRAY['source/'||p_channel];
  -- External identity (scoped by owner and channel) wins, as in the legacy service. A removed
  -- item is never revived or reported as an accepted duplicate.
  IF v_ext IS NOT NULL THEN
    SELECT s.id INTO hit_saved FROM public.saved_urls s WHERE s.user_id=p_user AND s.channel=p_channel AND s.external_id=v_ext;
  END IF;
  IF v_ext IS NOT NULL AND hit_saved IS NOT NULL THEN
    SELECT i.id, i.canonical_id, i.removed_at IS NOT NULL, i.current_revision_id IS NOT NULL
      INTO hit_item, hit_canonical, hit_removed, hit_imported
      FROM public.content_item i WHERE i.user_id=p_user AND i.saved_url_id=hit_saved
      ORDER BY (i.removed_at IS NULL) DESC, i.id LIMIT 1;
    IF hit_removed THEN RETURN jsonb_build_object('ok',false,'code','ITEM_REMOVED'); END IF;
    RETURN jsonb_build_object('ok',true,'status','duplicate','reason','external_id','saved_id',hit_saved,
      'item_id',hit_item,'canonical_id',hit_canonical,'imported',coalesce(hit_imported,false),
      'canonical_path',(SELECT i.canonical_path FROM public.content_item i WHERE i.id=hit_item));
  END IF;

  IF v_url_norm IS NOT NULL THEN
    v_saved_url := v_url; v_source_type := 'webpage';
    SELECT i.id, i.saved_url_id, i.canonical_id, i.removed_at IS NOT NULL, i.current_revision_id IS NOT NULL
      INTO hit_item, hit_saved, hit_canonical, hit_removed, hit_imported
      FROM public.content_item i
      WHERE i.user_id=p_user AND (i.url_norm=v_url_norm OR i.id IN (SELECT al.item_id FROM public.knowledge_identity_alias al
        WHERE al.user_id=p_user AND al.kind='url' AND al.normalization_version='url-conservative-v1'
          AND al.alias_hash=encode(sha256(convert_to(v_url_norm,'UTF8')),'hex')))
      ORDER BY (i.removed_at IS NULL) DESC, i.id LIMIT 1;
  ELSE
    -- Only the audited note_clip / note: representation gets exact body identity.
    v_body_hash := encode(sha256(convert_to(v_body,'UTF8')),'hex');
    v_saved_url := 'note://'||p_channel||'/'||coalesce(encode(sha256(convert_to(v_ext,'UTF8')),'hex'),v_body_hash);
    v_source_type := 'note_clip';
    SELECT i.id, i.saved_url_id, i.canonical_id, i.removed_at IS NOT NULL, i.current_revision_id IS NOT NULL
      INTO hit_item, hit_saved, hit_canonical, hit_removed, hit_imported
      FROM public.content_item i JOIN public.knowledge_identity_alias al ON al.item_id=i.id
      WHERE i.user_id=p_user AND al.user_id=p_user AND al.kind='body' AND al.normalization_version='body-exact-v1'
        AND al.alias_hash=v_body_hash
      ORDER BY (i.removed_at IS NULL) DESC, i.id LIMIT 1;
  END IF;
  IF hit_item IS NOT NULL THEN
    IF hit_removed THEN RETURN jsonb_build_object('ok',false,'code','ITEM_REMOVED'); END IF;
    RETURN jsonb_build_object('ok',true,'status','duplicate','reason',CASE WHEN v_url_norm IS NULL THEN 'body' ELSE 'url' END,
      'saved_id',hit_saved,'item_id',hit_item,'canonical_id',hit_canonical,'imported',hit_imported,
      'canonical_path',(SELECT i.canonical_path FROM public.content_item i WHERE i.id=hit_item));
  END IF;
  v_norm_host := regexp_replace(split_part(split_part(v_url_norm,'://',2),'/',1),':[0-9]+$','');
  -- An old row with this URL, or a canonically equivalent one (case, default port, fragment,
  -- UTM) that the identity checks above did not resolve, needs an operator, not a guess.
  SELECT s.id INTO hit_saved FROM public.saved_urls s WHERE s.user_id=p_user
    AND (s.url=v_saved_url OR (v_norm_host IS NOT NULL AND strpos(lower(s.url),v_norm_host)>0
      AND public.knowledge_legacy_url_norm(s.url)=v_url_norm))
    LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok',false,'code','LEGACY_IDENTITY_REVIEW_REQUIRED');
  END IF;

  BEGIN
    v_permit := knowledge_fence_private.permit(p_user,'saved_urls','INSERT',null,jsonb_build_object(
      'user_id',p_user,'url',v_saved_url,'title',v_title,'content',v_body,'source_type',v_source_type,'channel',p_channel,
      'tags',to_jsonb(v_tags),'external_id',v_ext,'source_path',v_source_path,'source_name',v_source_name,
      'imported_at',v_imported_at));
    INSERT INTO public.saved_urls(user_id,url,title,content,source_type,channel,tags,external_id,source_path,source_name,imported_at)
      VALUES(p_user,v_saved_url,v_title,v_body,v_source_type,p_channel,v_tags,v_ext,v_source_path,v_source_name,v_imported_at)
      RETURNING * INTO saved;
    PERFORM knowledge_fence_private.finish(v_permit);
    applied := public.knowledge_legacy_import_apply(p_user,saved.id,
      encode(sha256(convert_to(to_jsonb(saved)::text,'UTF8')),'hex'),v_url_norm,epoch);
    IF (applied->>'ok') IS DISTINCT FROM 'true' OR applied->>'status' IS DISTINCT FROM 'imported' THEN
      RAISE EXCEPTION USING errcode='PAI01', message=coalesce(applied->>'code','LEGACY_IMPORT_FAILED');
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'PAI01' THEN
      RETURN jsonb_build_object('ok',false,'code',SQLERRM);
    WHEN unique_violation THEN
      RETURN jsonb_build_object('ok',false,'code','LEGACY_IDENTITY_REVIEW_REQUIRED');
  END;
  RETURN jsonb_build_object('ok',true,'status','queued','imported',true,'saved_id',saved.id,
    'item_id',applied->>'item_id','revision_id',applied->>'revision_id',
    'canonical_id',(SELECT i.canonical_id FROM public.content_item i WHERE i.id=(applied->>'item_id')::uuid),
    'canonical_path',(SELECT i.canonical_path FROM public.content_item i WHERE i.id=(applied->>'item_id')::uuid),
    'saved_at',saved.created_at);
END $$;

REVOKE ALL ON FUNCTION public.knowledge_channel_import(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_channel_import(uuid,text,jsonb) TO service_role;
COMMIT;
