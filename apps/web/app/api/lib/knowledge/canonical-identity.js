// app/api/lib/knowledge/canonical-identity.js
//
// Stable canonical identity for a knowledge item (OSBORN Knowledge Layer M1).
//
// `saved_urls.id` is a per-row PK: a delete-and-resave, or the same article
// arriving through a second channel, mints a NEW id. The canonical_id must be
// STABLE — the same source resolves to the same identity every time — so it is
// a deterministic function of the dedup signals rather than a database default.
//
// Identity model is aligned with dedup.js (title-primary): the key is anchored
// on the normalized TITLE, corroborated by the strongest available secondary
// signal (URL > content hash > author). Two saves that dedup.js would call the
// same article derive the same canonical_id; a different title derives a
// different id even when the URL matches — exactly the title-primary policy.
//
// This module has ZERO database or network dependencies — pure JS, so the
// canonical_id is always available in-process even before the content_item
// table is wired. The repository layer is responsible for get-or-create and
// for reusing an existing row's canonical_id when a pairwise dedup match is
// found across a title bucket.

import { createHash } from "node:crypto";
import { normalizeUrl, normalizeTitle, normalizeAuthor, contentHash } from "./dedup.js";

// Fixed namespace UUID for the OSBORN Knowledge Layer. Deriving canonical_ids
// under a namespace keeps them from colliding with any other v5 UUIDs and lets
// us rotate the space in the future if the keying scheme ever changes.
const OSBORN_KNOWLEDGE_NAMESPACE = "6f9b1e2c-8a3d-5c47-9b21-0d7e4a1f6c88";

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * RFC-4122 v5 UUID (SHA-1, namespaced). Deterministic: the same key always
 * yields the same UUID. Exported so callers can hash a pre-composed key.
 *
 * @param {string} key
 * @returns {string} canonical UUID
 */
export function canonicalIdForKey(key) {
  const ns = uuidToBytes(OSBORN_KNOWLEDGE_NAMESPACE);
  const name = Buffer.from(String(key), "utf-8");
  const hash = createHash("sha1")
    .update(Buffer.concat([Buffer.from(ns), name]))
    .digest();
  const b = hash.subarray(0, 16);
  // Set version (5) and RFC-4122 variant bits.
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Buffer.from(b).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * @typedef {Object} CanonicalIdentity
 * @property {string} canonicalId   Stable RFC-4122 v5 UUID.
 * @property {string} canonicalKey  The human-inspectable key it was hashed from.
 * @property {'url'|'content'|'author'|'title-only'|'url-only'} signal
 *   Which corroborating signal anchored the key.
 */

/**
 * Derive a stable canonical identity from a single incoming item.
 *
 * @param {Object} item
 * @param {string} [item.title]
 * @param {string} [item.url]
 * @param {string} [item.author]
 * @param {string} [item.source_name]
 * @param {string} [item.content]
 * @returns {CanonicalIdentity}
 * @throws {Error} when no usable identity signal is present.
 */
export function deriveCanonicalIdentity(item = {}) {
  const titleNorm = normalizeTitle(item.title);
  const urlNorm = normalizeUrl(item.url) || "";
  const hash = contentHash(item.content);
  const authorNorm = normalizeAuthor(item.author || item.source_name);

  // Title-primary: when a title exists, anchor on it and corroborate with the
  // strongest available secondary signal so re-saves collapse but genuinely
  // different articles stay separate.
  if (titleNorm) {
    let signal;
    let corroborator;
    if (urlNorm) {
      signal = "url";
      corroborator = urlNorm;
    } else if (hash) {
      signal = "content";
      corroborator = `sha256:${hash}`;
    } else if (authorNorm) {
      signal = "author";
      corroborator = `by:${authorNorm}`;
    } else {
      signal = "title-only";
      corroborator = "";
    }
    const canonicalKey = `title:${titleNorm} ${corroborator}`;
    return { canonicalId: canonicalIdForKey(canonicalKey), canonicalKey, signal };
  }

  // No title: a URL-only bookmark is legitimately identified by its URL.
  if (urlNorm) {
    const canonicalKey = `url:${urlNorm}`;
    return { canonicalId: canonicalIdForKey(canonicalKey), canonicalKey, signal: "url-only" };
  }

  throw new Error("Cannot derive canonical identity: no usable identity signal (title, url, or content).");
}
