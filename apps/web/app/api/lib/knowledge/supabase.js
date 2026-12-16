// app/api/lib/knowledge/supabase.js — Supabase client for knowledge pipeline
import { createClient } from "@supabase/supabase-js";
import { requireUserId } from "../auth/require-user-id.js";

let _client = null;
let _serviceClient = null;
let _mcpClient = null;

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
  return _serviceClient ??= createServiceClient();
}

// Bound each MCP upstream request, including deferred audit, independently
// of batch jobs and other service clients. A timeout can hide a committed
// write, so keep retries with the caller and its original idempotency key.
export function getMcpSupabase() {
  return _mcpClient ??= createServiceClient({ timeout: 3500 });
}

function createServiceClient(db) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required for PA Cloud service operations");
  }
  return createClient(url, key, {
    ...(db ? { db } : {}),
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

// Reset singleton (for testing)
export function _resetClient() { _client = null; _serviceClient = null; _mcpClient = null; }

// Phase 3 scoping (design doc 37, blueprint v2 §16 Phase 1)：所有读写接受可选
// scope = { userId, scopeReads }。
// - userId     → 写入时 stamp user_id（flag OFF 时也无害）
// - scopeReads → 为 true 时读查询追加 .eq('user_id')；buildScope 在解析出用户时恒为 true（P0-b2）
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
  // Fail closed: the row's owner is always stated by the caller, never by the
  // saved_urls.user_id column default (second-user design §3.1, P0-a3).
  const effectiveUserId = requireUserId(scope.userId || userId, "recordSavedUrl");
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
    user_id: effectiveUserId,
    ...(external?.id ? { external_id: external.id } : {}),
    ...(external?.source_path ? { source_path: external.source_path } : {}),
    ...(external?.source_name ? { source_name: external.source_name } : {}),
    ...(external?.imported_at ? { imported_at: external.imported_at } : {}),
  };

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

/** Retired before any configuration, provider or database access. */
export async function generateDigestOnSave() {
  return { ok: false, state: 'retired', code: 'DIGEST_AUTOMATION_RETIRED' };
}

/**
 * Enqueue article for offline sync.
 *
 * `user_id` is required (scope.userId wins over article.userId): the
 * `articles_queue` owner default was dropped in 20260703191800, and no PA
 * writer may rely on a column default for ownership (second-user design §3.1).
 */
export async function enqueue(article, scope = {}, client = null) {
  const effectiveUserId = requireUserId(scope.userId || article.userId, "enqueue");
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
    user_id: effectiveUserId,
  };
  const { data, error } = await sb
    .from("articles_queue")
    .insert(payload)
    .select("id")
    .single();

  if (error) throw error;
  return data;
}

const OWNER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Non-owner rows pending in `articles_queue` must not exist (second-user design §3.3: a non-owner
 * capture is canonical-only and never enqueues). Count them — never their content — so the owner
 * sees the invariant break in the logs. Best effort: a counting failure never blocks the sync.
 */
async function observeNonOwnerQueueRows(sb, ownerUserId, log = console.warn) {
  try {
    const { count, error } = await sb
      .from("articles_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending")
      .neq("user_id", ownerUserId);
    if (!error && typeof count === "number" && count > 0) {
      log("[knowledge-sync] articles_queue has pending rows owned by a non-owner", { count });
    }
  } catch {
    // observation only
  }
}

/**
 * Dequeue pending articles for sync.
 *
 * The consumer writes the OWNER's local vault, so only the owner's rows are dequeued
 * (`user_id = OWNER_USER_ID`, §3.3). Without a configured owner nothing is dequeued: the
 * materializer must never write another user's note into the owner's vault.
 */
export async function dequeue(limit = 10, { ownerUserId = process.env.OWNER_USER_ID, log } = {}) {
  const owner = typeof ownerUserId === "string" && OWNER_UUID.test(ownerUserId.trim()) ? ownerUserId.trim() : null;
  if (!owner) {
    (log || console.warn)("[knowledge-sync] OWNER_USER_ID is not configured; nothing dequeued");
    return [];
  }
  const sb = getSupabase();
  await observeNonOwnerQueueRows(sb, owner, log);
  const { data, error } = await sb
    .from("articles_queue")
    .select("*")
    .eq("status", "pending")
    .eq("user_id", owner)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) throw error;
  if (!data?.length) return [];

  // Mark as processing (owner rows only, matching the select above)
  const ids = data.map((r) => r.id);
  await sb
    .from("articles_queue")
    .update({ status: "processing" })
    .eq("user_id", owner)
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
