// app/api/lib/knowledge/canonical-store.js
//
// OSBORN Knowledge Layer M1 — persistence for the canonical layer
// (content_item + source_asset, migration 0020). Sits ALONGSIDE saved_urls;
// it never replaces it and never blocks a save. Every function here is
// best-effort: the caller wraps persistCanonical() so a failure logs and the
// save still succeeds.
//
// Scope handling matches knowledge/supabase.js: scope.userId stamps user_id
// (required — content_item.user_id is NOT NULL with no default), scope.scopeReads
// gates the read filter.

import { bridgeEnabled, requireBridge } from "../bridge/service.js";
import { getServiceSupabase, applyReadScope } from "./supabase.js";
import { normalizeTitle, normalizeUrl, contentHash } from "./dedup.js";
import { deriveCanonicalIdentity } from "./canonical-identity.js";
import { stampPersonalWorkspaceIfUnassigned, ensurePersonalWorkspace } from "./workspace-store.js";

/**
 * Resolve (get-or-create) the canonical content_item for an article the UI
 * knows only by title/url — the bridge that lets the frontend assign a
 * saved_urls article to a workspace even when no content_item exists yet.
 * Reuses the M1 identity + upsert; no new schema.
 *
 * @returns {Promise<{ id: string, canonical_id: string } | null>}
 */
export async function resolveOrCreateContentItem({ title, url, content, channel, savedUrlId } = {}, scope = {}) {
  let identity;
  try {
    identity = deriveCanonicalIdentity({ title, url, content });
  } catch {
    return null; // no usable identity signal
  }
  let ownedSavedUrlId = null;
  if (savedUrlId && scope.userId) {
    const sb = getServiceSupabase();
    const { data, error } = await sb
      .from("saved_urls")
      .select("id")
      .eq("id", savedUrlId)
      .eq("user_id", scope.userId)
      .maybeSingle();
    if (error) throw error;
    ownedSavedUrlId = data?.id || null;
    // One content_item per saved row (the legacy fence's import invariant): reuse the
    // existing mapping instead of deriving a second identity from changed metadata.
    if (ownedSavedUrlId) {
      const mapped = await sb.from("content_item").select("id, canonical_id")
        .eq("user_id", scope.userId).eq("saved_url_id", ownedSavedUrlId).maybeSingle();
      if (mapped.error) throw mapped.error;
      if (mapped.data) return mapped.data;
    }
  }

  if (scope.userId) {
    const target = await getServiceSupabase().from("content_item")
      .select("id, canonical_id, saved_url_id, current_revision_id")
      .eq("user_id", scope.userId).eq("canonical_id", identity.canonicalId).maybeSingle();
    if (target.error) throw target.error;
    // An imported (revisioned) item belongs to the canonical layer: no metadata refresh.
    if (target.data?.current_revision_id) return { id: target.data.id, canonical_id: target.data.canonical_id };
    // Never re-point an item that already maps another saved row.
    if (target.data?.saved_url_id && target.data.saved_url_id !== ownedSavedUrlId) ownedSavedUrlId = null;
  }

  const item = await upsertContentItem(
    {
      canonicalId: identity.canonicalId,
      titleNorm: normalizeTitle(title),
      urlNorm: normalizeUrl(url) || null,
      contentHash: contentHash(content),
      channel: channel || "web",
      identitySignal: identity.signal,
      // Link back to the saved_urls row so the knowledge list can filter by
      // workspace (content_item.saved_url_id → saved_urls.id).
      savedUrlId: ownedSavedUrlId,
    },
    scope,
  );
  return item?.id ? item : null;
}

/**
 * Get-or-create the canonical content_item for a derived identity.
 *
 * Upserts on the (user_id, canonical_id) unique key: the first save inserts,
 * every later save of the same source bumps last_seen_at and refreshes the
 * latest metadata while keeping the SAME row (stable identity).
 *
 * @returns {Promise<{ id: string, canonical_id: string } | null>}
 */
export async function upsertContentItem(fields, scope = {}) {
  const { canonicalId, titleNorm, urlNorm, contentHash: hash, channel, identitySignal, savedUrlId } = fields;
  if (!canonicalId) return null;
  if (!scope.userId) return null; // NOT NULL user_id — no owner default on this table

  const sb = getServiceSupabase();
  const payload = {
    canonical_id: canonicalId,
    user_id: scope.userId,
    title_norm: titleNorm || "",
    url_norm: urlNorm || null,
    content_hash: hash || null,
    channel: channel || null,
    identity_signal: identitySignal || null,
    ...(savedUrlId ? { saved_url_id: savedUrlId } : {}),
    last_seen_at: new Date().toISOString(),
    // first_seen_at intentionally omitted: DEFAULT now() on insert, untouched on update.
  };

  const { data, error } = await sb
    .from("content_item")
    .upsert(payload, { onConflict: "user_id,canonical_id" })
    .select("id, canonical_id")
    .single();

  if (error) throw error;
  return data;
}

/**
 * Record a source asset for a content_item. Asset-level dedup is enforced by
 * the unique index on (content_item_id, coalesce(uri,''), coalesce(byte_hash,''));
 * a duplicate insert is swallowed and the existing row returned.
 *
 * @returns {Promise<{ id: string } | null>}
 */
export async function recordSourceAsset(fields, scope = {}) {
  const { contentItemId, kind, uri, byteHash, metadata } = fields;
  if (!contentItemId) return null;
  if (!scope.userId) return null;

  const sb = getServiceSupabase();
  const payload = {
    content_item_id: contentItemId,
    user_id: scope.userId,
    kind: kind || "unknown",
    uri: uri || null,
    byte_hash: byteHash || null,
    metadata: metadata || {},
  };

  const { data, error } = await sb
    .from("source_asset")
    .insert(payload)
    .select("id")
    .single();

  if (data) return data;
  // Unique-violation on the asset dedup index → fetch and reuse the existing row.
  if (error && /duplicate|unique/i.test(error.message || "")) {
    const { data: existing } = await applyReadScope(
      sb
        .from("source_asset")
        .select("id")
        .eq("content_item_id", contentItemId)
        .eq("uri", uri || "")
        .eq("byte_hash", byteHash || ""),
      scope,
    ).maybeSingle();
    return existing || null;
  }
  if (error) throw error;
  return null;
}

/**
 * Orchestrate canonical persistence for one save. Best-effort and fail-safe:
 * returns null (never throws) so the knowledge-save hot path is never broken
 * by a canonical-layer issue. Reuses dedup.js normalizers so the persisted
 * signals match what deriveCanonicalIdentity() hashed.
 *
 * @param {Object} args
 * @param {{ canonicalId: string, signal: string }} args.identity
 * @param {string} [args.title]
 * @param {string} [args.url]
 * @param {string} [args.content]
 * @param {string} [args.channel]
 * @param {string} [args.sourceType]  drives source_asset.kind
 * @param {string} [args.savedUrlId]  saved_urls row this materialized from
 * @param {Object} [scope]
 * @returns {Promise<{ contentItemId: string, assetId: string|null } | null>}
 */
export async function persistCanonical(args, scope = {}) {
  try {
    const { identity, title, url, content, channel, sourceType, savedUrlId } = args;
    if (!identity?.canonicalId) return null;

    const urlNorm = normalizeUrl(url) || null;
    const hash = contentHash(content);
    if (bridgeEnabled()) {
      const sb = getServiceSupabase();
      await requireBridge(sb);
      const workspace = await ensurePersonalWorkspace(scope);
      const { data, error } = await sb.rpc("pa_bridge_capture", {
        p_user: scope.userId, p_saved: savedUrlId, p_candidate: identity.canonicalId,
        p_title: normalizeTitle(title), p_url: urlNorm, p_channel: channel || null,
        p_signal: identity.signal, p_workspace: workspace?.id || null, p_available: !!content && sourceType !== "bookmark",
      });
      if (error) throw error;
      return data;
    }


    let linkSavedUrlId = savedUrlId;
    // Reuse the persisted owner's identity when titles or paths change.
    let stableIdentity = identity.canonicalId;
    if (scope.userId && (savedUrlId || urlNorm)) {
      const sb = getServiceSupabase();
      let query = sb.from("content_item").select("canonical_id").eq("user_id", scope.userId);
      query = savedUrlId ? query.eq("saved_url_id", savedUrlId) : query.eq("url_norm", urlNorm);
      let { data, error } = await query.maybeSingle();
      if (error) throw error;
      if (!data && urlNorm) {
        const match = await sb.from("content_item").select("canonical_id").eq("user_id", scope.userId).eq("url_norm", urlNorm).maybeSingle();
        if (match.error) throw match.error;
        data = match.data;
      }
      stableIdentity = data?.canonical_id || stableIdentity;
    }
    // An item that already carries a canonical body (revision) belongs to the canonical import:
    // a legacy save must neither re-point its saved_url_id nor refresh its metadata.
    if (scope.userId) {
      const { data: target, error } = await getServiceSupabase().from("content_item").select("id, current_revision_id, saved_url_id")
        .eq("user_id", scope.userId).eq("canonical_id", stableIdentity).maybeSingle();
      if (error) throw error;
      if (target?.current_revision_id) {
        console.warn("[canonical] legacy save left an imported item unchanged");
        return null;
      }
      // One content_item per saved row: never re-point an item that maps another saved row.
      if (target?.saved_url_id && target.saved_url_id !== savedUrlId) linkSavedUrlId = null;
    }
    const item = await upsertContentItem(
      {
        canonicalId: stableIdentity,
        titleNorm: normalizeTitle(title),
        urlNorm,
        contentHash: hash,
        channel,
        identitySignal: identity.signal,
        savedUrlId: linkSavedUrlId,
      },
      scope,
    );
    if (!item?.id) return null;

    const asset = await recordSourceAsset(
      {
        contentItemId: item.id,
        kind: sourceType || (url ? "url" : "note"),
        uri: url || null,
        byteHash: hash,
      },
      scope,
    );

    // M4: land the item in the caller's personal workspace by default (only
    // if still unassigned — a deliberate share to an org workspace wins).
    // Its own try so a workspace hiccup never drops the content_item result.
    let workspaceId = null;
    try {
      workspaceId = await stampPersonalWorkspaceIfUnassigned(item.id, scope);
    } catch (e) {
      console.error("[canonical] personal-workspace stamp failed:", e?.message);
    }

    return { contentItemId: item.id, canonicalId: item.canonical_id, assetId: asset?.id || null, workspaceId,
      versionId: null, bridgeState: "snapshot_required" };
  } catch (e) {
    console.error("[canonical] persist failed:", e?.message);
    return null;
  }
}
