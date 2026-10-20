// app/api/knowledge-content/route.js — Fetch full article content
// GET /api/knowledge-content?id=<uuid>
// Reads from Supabase saved_urls.content column (stored at save time)
// Auth: concrete session user or private integration principal.
// Access: KNOWLEDGE_READER_V2 owner|allowlist (+ `knowledge_reader` grant), second-user design §3.2.

import { hash, validatePins } from '../lib/brain-cloud/contract.js';
import { NextResponse } from "next/server";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { featureEnabled } from "../lib/auth/feature-flag.js";
import { UUID, translationPreflight, translationContract } from "../lib/knowledge/translation-artifacts.js";
import { resolveTask } from "../lib/llm/client.js";

export async function GET(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId || !UUID.test(userId)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await featureEnabled('KNOWLEDGE_READER_V2', userId))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.toLowerCase();
  if (!id) {
    return NextResponse.json({ error: "id parameter required" }, { status: 400 });
  }
  if (!UUID.test(id)) {
    return NextResponse.json({ error: "id must be a valid UUID" }, { status: 400 });
  }

  try {
    const sb = getServiceSupabase();
    const readOriginal = () => sb.from("saved_urls").select("*").eq("id", id).eq("user_id", userId).single();
    let { data: article, error } = await readOriginal();
    if (error || !article) return NextResponse.json({ error: "Article not found" }, { status: 404 });
    let source = null;
    let translationStatus = 'available';
    try {
      // Readers use the configured primary model's recipe: stored translations stay visible without a key.
      const snapshot = await resolveTask('translate');
      source = await translationPreflight(sb, userId, id, translationContract(snapshot.primary));
      // Original and artifacts share the final locked source snapshot.
      article = source.original;
      if (!article || article.id !== id || article.user_id !== userId || article.content !== source.body) throw new Error('Invalid source snapshot');
    } catch (err) {
      source = null;
      translationStatus = err.status === 409 ? 'stale' : 'unavailable';
      if (!err.status || (err.status >= 500 && err.message !== 'TRANSLATION_SCHEMA_UNAVAILABLE'))
        console.error('[knowledge-content] translation', err.rpcCode || 'UNKNOWN');
      if (err.status === 404) return NextResponse.json({ error: "Article not found" }, { status: 404 });
      // Additive schema rollout must never prevent reading the original. Read
      // again after a conflict so the response cannot pair an old body with a new pin.
      ({ data: article, error } = await readOriginal());
      if (error || !article) return NextResponse.json({ error: "Article not found" }, { status: 404 });
    }

    let canonicalPins=null,contentStatus='legacy';
    if(await featureEnabled('BRAIN_MACHINE_ENABLED', userId)) {
      // New captures deliberately keep a legacy placeholder. Project the exact
      // owned canonical revision for reading; never overwrite saved_urls.
      const {data:canonical,error:canonicalError}=await sb.rpc('brain_machine_access',{p_user:userId,p_action:'reader_source',p_input:{saved_id:id}});
      if(!canonicalError&&canonical?.code==='BRAIN_NOT_FOUND')return NextResponse.json({error:'Article not found'},{status:404});
      try {
        if(canonicalError||canonical?.ok!==true||!['canonical','legacy_unverified','canonical_unavailable'].includes(canonical.content_status)||!(canonical.body===null||typeof canonical.body==='string'))throw new Error('Invalid canonical reader snapshot');
        contentStatus=canonical.content_status;
        if(canonical.pins) {
          validatePins(canonical.pins);
          if(contentStatus!=='canonical'||canonical.pins.saved_id!==id||typeof canonical.body!=='string'||hash(canonical.body)!==canonical.pins.body_hash)throw new Error('Invalid canonical reader snapshot');
        }else if(contentStatus==='canonical'||contentStatus==='canonical_unavailable'&&canonical.body!==null)throw new Error('Invalid canonical reader snapshot');
        if(!canonical.pins||!source||['item_id','revision_id','body_hash','capture_epoch'].some(k=>source[k]!==canonical.pins[k])) {
          source=null;translationStatus='stale';
        }
        article={...article,content:canonical.body};canonicalPins=source?null:canonical.pins;
      } catch {
        // A failed canonical projection is not proof that a legacy placeholder is
        // the original. Retain stored data, but make this read's failure explicit.
        article={...article,content:null};source=null;translationStatus='unavailable';contentStatus='canonical_unavailable';
      }

    }

    return NextResponse.json({
      content_status: contentStatus,
      translation_status: translationStatus,
      translations: source?.artifacts || [],
      source_revision: source ? { item_id: source.item_id, revision_id: source.revision_id,
        body_hash: source.body_hash, capture_epoch: source.capture_epoch, target_language: source.target_language, recipe_version: source.recipe_version } : canonicalPins,
      id: article.id,
      user_id: userId,
      title: article.title,
      summary: article.summary || null,
      digest: article.digest || null,
      content: article.content || null,
      source: article.url || null,
      url: article.url || null,
      created_at: article.created_at,
      source_name: article.source_name || null,
      author: article.author || null,
      starred_at: article.starred_at || null,
      bridge_revision: article.bridge_revision,
      tags: article.tags || [],
      channel: article.channel || null,
      source_type: article.source_type || null,
      saved: article.created_at,
      read_at: article.read_at,
      obsidian_path: article.obsidian_path,
    }, { headers: { "Cache-Control":"private, no-store", Vary:"Cookie, Authorization" } });
  } catch (err) {
    console.error("[knowledge-content]", "READ_FAILED");
    return NextResponse.json({ error: "Content unavailable" }, { status: 500 });
  }
}
