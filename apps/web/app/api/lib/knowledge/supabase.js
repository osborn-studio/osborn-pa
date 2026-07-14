// app/api/lib/knowledge/supabase.js — Supabase client for knowledge pipeline
import { createClient } from "@supabase/supabase-js";

let _client = null;
let _serviceClient = null;

export function getSupabase() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  // Service-role first: this singleton runs server-side with no user JWT,
  // so once RLS is on (migration 0013) the anon key would see
  // auth.uid() = null and every query would be rejected. Isolation is
  // enforced app-side via { userId, scopeReads } (resolve-user.js).
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY required");
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

/** Server-only client for authenticated PA Cloud orchestration behind RLS. */
export function getServiceSupabase() {
  if (_serviceClient) return _serviceClient;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required for PA Cloud service operations");
  }
  _serviceClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return _serviceClient;
}

// Reset singleton (for testing)
export function _resetClient() { _client = null; _serviceClient = null; }

// Phase 3 scoping (design doc 37, blueprint v2 §16 Phase 1)：所有读写接受可选
// scope = { userId, scopeReads }。
// - userId     → 写入时 stamp user_id（flag OFF 时也无害）
// - scopeReads → 为 true 时读查询追加 .eq('user_id')；MULTI_TENANT_READS 打开前恒为 false
// 与 canonical-goals.js / canonical-schedule.js 的约定完全一致。

/** 给读查询追加 user_id 过滤（scopeReads 时）。链式查询原样返回。 */
export function applyReadScope(query, scope = {}) {
  if (scope.scopeReads && scope.userId) return query.eq("user_id", scope.userId);
  return query;
}

/**
 * Check if URL already saved. Uses INSERT ON CONFLICT to be atomic.
 * Returns { isDuplicate: boolean, existingRecord?: object }
 */
export async function checkDuplicate(url, scope = {}, client = null) {
  // `client` lets user-scoped callers pass the service client (which bypasses
  // RLS) for the knowledge-to-action writes; `scope` applies the multi-tenant
  // read filter so a service-client caller still only sees its own rows.
  const sb = client || getSupabase();
  const { data: existing } = await applyReadScope(
    sb
      .from("saved_urls")
      .select("id, url, title, tags, obsidian_path, created_at, archived_at")
      .eq("url", url),
    scope,
  ).maybeSingle();

  if (existing) {
    // Archived articles can be overwritten — delete old record so new one takes its place
    if (existing.archived_at) {
      await applyReadScope(
        sb.from("saved_urls").delete().eq("id", existing.id),
        scope,
      );
      return { isDuplicate: false };
    }
    return { isDuplicate: true, existingRecord: existing };
  }
  return { isDuplicate: false };
}

export async function findByExternalIdentity({ userId, channel, externalId }, client = null) {
  if (!externalId) return null;
  let query = (client || getSupabase())
    .from("saved_urls")
    .select("id, url, title, tags, obsidian_path, created_at, external_id, channel")
    .eq("channel", channel)
    .eq("external_id", externalId);
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Record a saved URL for dedup tracking
 */
export async function recordSavedUrl({
  url,
  title,
  tags,
  obsidianPath,
  summary,
  channel,
  content,
  sourceType,
  userId,
  external,
}, scope = {}, client = null) {
  const sb = client || getSupabase();
  // For text notes without a URL, generate a unique pseudo-URL
  // (saved_urls.url has NOT NULL constraint)
  const effectiveUrl = url || `note://${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    url: effectiveUrl,
    title,
    tags: tags || [],
    obsidian_path: obsidianPath,
    summary: summary || null,
    channel: channel || null,
    content: content || null,
    source_type: sourceType || null,
    ...(userId ? { user_id: userId } : {}),
    ...(external?.id ? { external_id: external.id } : {}),
    ...(external?.source_path ? { source_path: external.source_path } : {}),
    ...(external?.source_name ? { source_name: external.source_name } : {}),
    ...(external?.imported_at ? { imported_at: external.imported_at } : {}),
  };
  if (scope.userId) payload.user_id = scope.userId;

  const { data, error } = await sb
    .from("saved_urls")
    .insert(payload)
    .select("id, url, title, tags, obsidian_path, created_at, channel, source_type")
    .single();
  // Ignore unique constraint violation (race condition safe)
  if (error && !error.message?.includes("duplicate")) {
    throw error;
  }
  if (data) return data;
  if (error?.message?.includes("duplicate")) {
    const scopeForFallback = scope.userId ? scope : (userId ? { userId, scopeReads: true } : scope);
    const { data: existing, error: fetchError } = await applyReadScope(
      sb
        .from("saved_urls")
        .select("id, url, title, tags, obsidian_path, created_at, channel, source_type")
        .eq("url", effectiveUrl),
      scopeForFallback,
    ).maybeSingle();
    if (fetchError) throw fetchError;
    return existing || null;
  }
  return null;
}

/**
 * Auto-generate content digest on save (background, non-blocking).
 * Produces structured digest: oneLiner, keyPoints, outline, takeaway.
 */
export async function generateDigestOnSave({ url, title, summary, content }, scope = {}) {
  const { chatCompletion } = await import("./llm.js");

  const text = content || summary || title || "";
  if (text.length < 20) return;

  const truncated = text.slice(0, 8000);
  const cn = (truncated.match(/[\u4e00-\u9fff]/g) || []).length;
  const isZh = cn / truncated.replace(/\s/g, "").length > 0.15;
  const lang = isZh ? "zh" : "en";
  const charCount = text.replace(/\s/g, "").length;
  const readMinutes = Math.max(1, Math.round(charCount / (isZh ? 400 : 1000)));

  const prompt = isZh
    ? `你是一个阅读助手。为这篇文章生成「内容梗概」，帮助读者在阅读前快速建立认知框架。

严格按 JSON 格式输出：
{
  "oneLiner": "一句话概括全文核心（30-40字）",
  "keyPoints": ["核心观点1（20字内）", "核心观点2", "核心观点3"],
  "outline": ["段落概述1（15字内）", "段落概述2", "..."],
  "takeaway": "读完的收获（一句话）"
}

要求：oneLiner 要有信息量，不是副标题。keyPoints 3-5个。outline 按原文顺序，最多8项。`
    : `Generate a bilingual "Content Digest" for pre-reading. The article is in English, but the reader is Chinese. Output BOTH English and Chinese for each field.

Output JSON only:
{
  "oneLiner": "English core summary (max 40 words)",
  "oneLinerCn": "中文一句话概括（30-40字，有信息量）",
  "keyPoints": ["EN key point 1", "EN key point 2", "EN key point 3"],
  "keyPointsCn": ["中文核心观点1", "中文核心观点2", "中文核心观点3"],
  "outline": ["EN section 1", "EN section 2"],
  "outlineCn": ["中文段落1", "中文段落2"],
  "takeaway": "English takeaway (one sentence)",
  "takeawayCn": "中文收获（一句话）"
}
keyPoints: 3-5 items. outline: max 8 items in reading order. Chinese translations should be natural, not literal.`;

  try {
    const raw = await chatCompletion({
      messages: [
        { role: "system", content: prompt },
        { role: "user", content: `标题: ${title || "无标题"}\n\n${truncated}` },
      ],
      max_tokens: 1024,
      temperature: 0.3,
      response_format: { type: "json_object" },
    });

    const digest = JSON.parse(raw);
    digest.readMinutes = readMinutes;
    digest.charCount = charCount;
    digest.lang = lang;

    const sb = getSupabase();
    const effectiveUrl = url || `note://${Date.now()}`;
    await applyReadScope(sb.from("saved_urls").update({ digest }).eq("url", effectiveUrl), scope);
    console.log("[digest-auto] generated for:", title?.slice(0, 40));
  } catch (e) {
    console.error("[digest-auto] failed:", e.message);
  }
}

/**
 * Enqueue article for offline sync.
 *
 * `scope.userId`, when present, stamps `user_id` on the insert so the
 * row is owned by the caller instead of falling back to the `articles_queue`
 * owner default (migration 0014). Once every caller passes a real user
 * the default can be dropped from the column.
 */
export async function enqueue(article, scope = {}, client = null) {
  const sb = client || getSupabase();
  const payload = {
    source_url: article.sourceUrl || null,
    title: article.title,
    summary: article.summary || null,
    content: article.content,
    folder: article.folder,
    filename: article.filename,
    tags: article.tags || [],
    input_type: article.inputType || "article",
    channel: article.channel || "telegram",
  };
  if (article.userId) payload.user_id = article.userId;
  if (scope.userId) payload.user_id = scope.userId;
  const { data, error } = await sb
    .from("articles_queue")
    .insert(payload)
    .select("id")
    .single();

  if (error) throw error;
  return data;
}

/**
 * Dequeue pending articles for sync
 */
export async function dequeue(limit = 10) {
  const sb = getSupabase();
  const { data, error } = await sb
    .from("articles_queue")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) throw error;
  if (!data?.length) return [];

  // Mark as processing
  const ids = data.map((r) => r.id);
  await sb
    .from("articles_queue")
    .update({ status: "processing" })
    .in("id", ids);

  return data;
}

/**
 * Mark queued article as synced
 */
export async function markSynced(id) {
  const sb = getSupabase();
  const { error } = await sb
    .from("articles_queue")
    .update({ status: "synced", synced_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

/**
 * Get unread count and recent titles
 */
export async function getUnreadStats(scope = {}) {
  const sb = getSupabase();
  const { count } = await applyReadScope(
    sb.from("saved_urls").select("*", { count: "exact", head: true }),
    scope,
  );

  const { data: recent } = await applyReadScope(
    sb
      .from("saved_urls")
      .select("title, url, created_at")
      .order("created_at", { ascending: false })
      .limit(5),
    scope,
  );

  return { count: count || 0, recent: recent || [] };
}

/**
 * Get weekly stats for digest
 */
export async function getWeeklyStats(scope = {}) {
  const sb = getSupabase();
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data } = await applyReadScope(
    sb
      .from("saved_urls")
      .select("title, tags, created_at")
      .gte("created_at", weekAgo)
      .order("created_at", { ascending: false }),
    scope,
  );

  return data || [];
}
