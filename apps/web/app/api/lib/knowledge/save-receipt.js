// Synchronous /api/knowledge-save receipt (W11, spec 2026-10-23-knowledge-save-receipt-v2-design.md).
// A strictly additive top-level `receipt` object. Producers tag their result with a non-enumerable
// Symbol (never serialized); the route attaches the receipt at its success exits. The receipt never
// copies request-supplied values: where a producer fell back to the request, the key is null.

export const RECEIPT_META = Symbol.for("pa.receipt-meta");
export const RECEIPT_VERSION = 1;

const PRODUCERS = new Set(["legacy_save", "channel_import", "ima_import", "legacy_capture"]);

/** Tag a producer's result in place (non-enumerable) and return it. Never throws. */
export function tagResult(result, producer, hints = {}) {
  if (result && typeof result === "object" && PRODUCERS.has(producer)) {
    Object.defineProperty(result, RECEIPT_META, {
      value: Object.freeze({ producer, hints: Object.freeze({ ...hints }) }),
      enumerable: false, configurable: true, writable: true,
    });
  }
  return result;
}

/** Configured public origin only (APP_URL, http/https). Never derived from a request. */
export function resolveReceiptOrigin(env = process.env) {
  try {
    const url = new URL(String(env.APP_URL || "").trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.host || url.origin === "null") return null;
    return url.origin;
  } catch {
    return null;
  }
}

const str = (value) => (typeof value === "string" && value !== "" ? value : null);
// Text notes are stored under a generated note:// placeholder (saved_urls.url is NOT NULL); it is not a source URL.
const sourceUrl = (value) => { const url = str(value); return url && !url.startsWith("note://") ? url : null; };

function materializationFor(result, producer) {
  if (producer === "legacy_capture") return "unknown";
  if (producer === "channel_import" || producer === "ima_import") {
    return result.duplicate || result.status !== "queued" ? "already_exists" : "pending";
  }
  if (result.duplicate) return "already_exists";
  switch (result.materialization?.sync_status) {
    case "materialized": return "materialized";
    case "pending_sync": return "pending";
    case "canonical_only": return "canonical_only";
    case "already_exists": return "already_exists";
    default: return "unknown";
  }
}

// Each branch yields { fields, sources } where sources names the origin of every non-null field.
function fieldsFor(result, producer, hints) {
  const canonical = result.canonical && typeof result.canonical === "object" ? result.canonical : {};
  const isDuplicate = result.duplicate != null;
  const none = {
    saved_id: null, canonical_id: null, content_item_id: null, revision_id: null, source_version_id: null,
    source_url: null, canonical_path: null, saved_at: null, external_id: null, duplicate: null,
  };

  if (producer === "legacy_save") {
    const fields = {
      ...none,
      saved_id: str(canonical.id),
      canonical_id: str(canonical.canonical_id),
      content_item_id: str(canonical.content_item_id),
      source_version_id: isDuplicate ? null : str(canonical.version_id),
      source_url: hints.source_url_fallback ? null : sourceUrl(canonical.source_url),
      canonical_path: str(canonical.canonical_path),
      saved_at: str(canonical.saved_at),
      // A save's canonical.external_id is a copy of the request's external.id; only an existing row's value counts.
      external_id: isDuplicate && !hints.external_id_fallback ? str(canonical.external_id) : null,
      duplicate: isDuplicate
        ? { behavior: str(result.duplicate.behavior), existing_saved_id: str(result.duplicate.existing_id), reason: null }
        : null,
    };
    return { fields, source: { saved_id: "row", canonical_id: "derived", content_item_id: "row", source_version_id: "row",
      source_url: "row", canonical_path: "row", saved_at: "row", external_id: "row" } };
  }

  if (producer === "channel_import") {
    const fields = {
      ...none,
      saved_id: isDuplicate ? str(result.duplicate.existing_id) : str(result.id),
      canonical_id: str(canonical.canonical_id),
      content_item_id: str(canonical.content_item_id),
      revision_id: isDuplicate ? null : str(canonical.revision_id),
      source_version_id: isDuplicate ? null : str(canonical.version_id),
      // queued: both are copies of request input; duplicate: row values unless the row read failed.
      source_url: isDuplicate && !hints.source_url_fallback ? sourceUrl(canonical.source_url) : null,
      canonical_path: str(canonical.canonical_path),
      saved_at: str(canonical.saved_at),
      external_id: isDuplicate && !hints.external_id_fallback ? str(canonical.external_id) : null,
      duplicate: isDuplicate
        ? { behavior: str(result.duplicate.behavior), existing_saved_id: str(result.duplicate.existing_id), reason: str(result.duplicate.reason) }
        : null,
    };
    const rowRead = isDuplicate && !hints.source_url_fallback;
    return { fields, source: { saved_id: "rpc", canonical_id: "rpc", content_item_id: "rpc", revision_id: "rpc",
      source_version_id: "rpc", source_url: "row", canonical_path: "rpc", saved_at: rowRead ? "row" : "rpc", external_id: "row" } };
  }

  if (producer === "ima_import") {
    // canonical.id here is the dedupe identity (the connector records it as paId), not saved_urls.id.
    const fields = {
      ...none,
      saved_id: str(result.id),
      canonical_id: str(canonical.id),
      content_item_id: str(canonical.item_id),
      revision_id: isDuplicate || result.status !== "queued" ? null : str(canonical.revision_id),
      duplicate: result.status === "duplicate"
        ? { behavior: "reuse_existing", existing_saved_id: str(result.id), reason: str(result.duplicate_reason) }
        : null,
    };
    return { fields, source: { saved_id: "rpc", canonical_id: "rpc", content_item_id: "rpc", revision_id: "rpc" } };
  }

  // legacy_capture: the RPC result itself; it returns no revision or version ids.
  const dup = result.duplicate && typeof result.duplicate === "object" ? result.duplicate : null;
  const fields = {
    ...none,
    saved_id: str(canonical.id),
    canonical_id: str(canonical.canonical_id),
    content_item_id: str(canonical.content_item_id),
    source_url: sourceUrl(canonical.source_url),
    canonical_path: str(canonical.canonical_path),
    saved_at: str(canonical.saved_at),
    external_id: str(canonical.external_id),
    duplicate: dup ? { behavior: str(dup.behavior), existing_saved_id: str(dup.existing_id), reason: null } : null,
  };
  return { fields, source: { saved_id: "rpc", canonical_id: "rpc", content_item_id: "rpc", source_url: "rpc",
    canonical_path: "rpc", saved_at: "rpc", external_id: "rpc" } };
}

function linksFor(origin, savedId, itemId, producer) {
  const base = typeof origin === "string" && origin ? origin : null;
  return {
    reader: base && savedId ? `${base}/knowledge?open=${encodeURIComponent(savedId)}` : null,
    reader_item: producer === "legacy_capture" && base && itemId
      ? `${base}/knowledge/reader?item=${encodeURIComponent(itemId)}` : null,
  };
}

export function buildReceipt(result, meta, { origin = null } = {}) {
  const { producer, hints = {} } = meta;
  const { fields, source } = fieldsFor(result, producer, hints);
  const links = linksFor(origin, fields.saved_id, fields.content_item_id, producer);
  const receipt = {
    version: RECEIPT_VERSION,
    path: producer,
    status: str(result.status),
    saved_id: fields.saved_id,
    canonical_id: fields.canonical_id,
    content_item_id: fields.content_item_id,
    revision_id: fields.revision_id,
    source_version_id: fields.source_version_id,
    source_url: fields.source_url,
    canonical_path: fields.canonical_path,
    saved_at: fields.saved_at,
    external_id: fields.external_id,
    materialization_state: materializationFor(result, producer),
    duplicate: fields.duplicate,
    links,
  };
  const provenance = {};
  for (const [key, origin_] of Object.entries(source)) if (receipt[key] != null) provenance[key] = origin_;
  for (const key of ["version", "path", "status", "materialization_state"]) if (receipt[key] != null) provenance[key] = "derived";
  if (receipt.duplicate) provenance.duplicate = "derived";
  if (links.reader || links.reader_item) provenance.links = "derived";
  receipt.provenance = provenance;
  return receipt;
}

/**
 * Returns { ...result, receipt }: one new top-level key, nothing else touched. A result without a
 * producer tag (or one that cannot be described) is returned unchanged; this never throws.
 */
export function attachReceipt(result, { origin = null } = {}) {
  try {
    const meta = result?.[RECEIPT_META];
    if (!meta || !PRODUCERS.has(meta.producer)) {
      console.warn("[knowledge-save] receipt_meta_missing");
      return result;
    }
    return { ...result, receipt: buildReceipt(result, meta, { origin }) };
  } catch {
    console.warn("[knowledge-save] receipt_build_failed");
    return result;
  }
}
