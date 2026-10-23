import { randomUUID } from "node:crypto";
import { tryDirectVaultWrite } from "../knowledge/legacy-vault-client.js";
import { extractContent, isInternalUrl } from "../knowledge/extract.js";
import { classifyContent, generateTitle } from "../knowledge/classify.js";
import { buildKnowledgeMarkdown } from "../knowledge/markdown.js";
import { deriveCanonicalIdentity } from "../knowledge/canonical-identity.js";
import { createKnowledgeRepository } from "../repositories/knowledge-supabase.js";
import { enqueueKnowledgeReview } from "./review-queue.js";
import { isNonOwnerUser } from "../auth/owner-integration.js";
import { tagResult } from "../knowledge/save-receipt.js";

// Fail-safe wrapper: the stable canonical_id is a nice-to-have enrichment on
// the response, never a reason to fail a save. An item with no usable identity
// signal (empty title + empty body + no URL) yields nulls instead of throwing.
function safeDeriveIdentity(item) {
  try {
    return deriveCanonicalIdentity(item);
  } catch {
    return { canonicalId: null, canonicalKey: null, signal: null };
  }
}

const CAPTURE_FOLDERS = new Set(["00-inbox", "05-knowledge", "03-projects/qinglvjian", "03-projects/humaner", "03-projects/idiving"]);

function safeRelativePath(value) {
  return typeof value === "string" && value.length > 0 && value.isWellFormed() && value.normalize("NFC") === value && Buffer.byteLength(value, "utf8") <= 1024
    && !/[\\:\x00-\x1f\x7f]/.test(value)
    && value.split("/").every((part) => part && !part.startsWith(".") && !/[ .]$/.test(part) && Buffer.byteLength(part, "utf8") <= 240);
}

function capturePath(title, proposedFolder, existingPath = null) {
  if (existingPath != null && existingPath !== "") {
    if (!safeRelativePath(existingPath) || !existingPath.endsWith(".md")) {
      throw new Error("INVALID_EXISTING_CANONICAL_PATH");
    }
    const parts = existingPath.split("/");
    const filename = parts.pop();
    return { obsidianPath: existingPath, filename, folder: parts.join("/") };
  }
  const folder = CAPTURE_FOLDERS.has(proposedFolder) ? proposedFolder : "00-inbox";
  const cleaned = String(title || "").toWellFormed().normalize("NFC").replace(/[/\\:*?"<>|#\[\]\x00-\x1f\x7f]/g, "").replace(/\s+/g, "-").replace(/^\.+/, "");
  let stem = "";
  for (const character of cleaned) {
    if (Buffer.byteLength(stem + character, "utf8") > 160) break;
    stem += character;
  }
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const filename = `${stem || "untitled"}-${date}-${randomUUID()}.md`;
  return { folder, filename, obsidianPath: `${folder}/${filename}` };
}

function buildDeepLinkCandidates({ id, sourceUrl, obsidianPath }) {
  return {
    web_reader: id ? `/knowledge?open=${id}` : null,
    source_url: sourceUrl || null,
    obsidian_path: obsidianPath || null,
  };
}

function buildCanonicalMetadata({
  id,
  sourceUrl,
  obsidianPath,
  createdAt,
  externalId,
  identity = null,
  canonicalRecord = null,
}) {
  return {
    id: id || null,
    // M1: stable canonical identity — deterministic from the dedup signals, so
    // the same source keeps one canonical_id across re-saves, overwrites, and
    // note renames (unlike `id`, which is the mutable saved_urls row PK).
    canonical_id: canonicalRecord?.canonicalId || (process.env.PA_BRIDGE_ENABLED === "on" ? null : identity?.canonicalId) || null,
    canonical_key: identity?.canonicalKey || null,
    identity_signal: identity?.signal || null,
    // content_item / source_asset row ids, present when the canonical layer
    // persisted successfully (best-effort; null when it didn't run or failed).
    content_item_id: canonicalRecord?.contentItemId || null,
    source_asset_id: canonicalRecord?.assetId || null,
    version_id: canonicalRecord?.versionId || null,
    bridge_state: canonicalRecord?.bridgeState || "snapshot_required",
    source_url: sourceUrl || null,
    obsidian_path: obsidianPath || null,
    canonical_path: obsidianPath || null,
    saved_at: createdAt || null,
    external_id: externalId || null,
    deep_link_candidates: buildDeepLinkCandidates({ id, sourceUrl, obsidianPath }),
  };
}

function buildDuplicateResult(existingRecord, fallbackUrl) {
  return {
    result: tagResult({
      ok: true,
      title: existingRecord?.title || fallbackUrl,
      folder: "",
      tags: existingRecord?.tags || [],
      status: "duplicate",
      obsidian_path: existingRecord?.obsidian_path || null,
      canonical: buildCanonicalMetadata({
        id: existingRecord?.id,
        sourceUrl: existingRecord?.url || fallbackUrl,
        obsidianPath: existingRecord?.obsidian_path,
        createdAt: existingRecord?.created_at,
        externalId: existingRecord?.external_id,
        identity: safeDeriveIdentity({
          title: existingRecord?.title,
          url: existingRecord?.url || fallbackUrl,
          content: existingRecord?.content,
        }),
      }),
      lifecycle: {
        corpus_state: existingRecord?.corpus_state || "pending",
        action_state: existingRecord?.action_state || "pending",
        review_status: "pending",
      },
      materialization: buildMaterializationMetadata({ status: "duplicate" }),
      duplicate: {
        behavior: "reuse_existing",
        existing_id: existingRecord?.id || null,
        existing_obsidian_path: existingRecord?.obsidian_path || null,
        saved_at: existingRecord?.created_at || null,
      },
    }, "legacy_save", { source_url_fallback: !existingRecord?.url }),
  };
}

function buildMaterializationMetadata({ status, queueId = null, directWriteBlockedReason = null, directWriteOutcome = null, directWriteFailure = null, canonicalOnly = false }) {
  // canonical_only (§3.3): a non-owner's row exists in the canonical layer only — no vault
  // write was attempted and nothing was queued for the owner's local materializer.
  const syncStatus = canonicalOnly
    ? "canonical_only"
    : status === "saved"
      ? "materialized"
      : status === "queued"
        ? "pending_sync"
        : "already_exists";
  return {
    status,
    sync_status: syncStatus,
    queue_id: queueId,
    ...(directWriteOutcome ? { direct_write_outcome: directWriteOutcome } : {}),
    ...(directWriteFailure ? { direct_write_failure: directWriteFailure } : {}),
    ...(directWriteBlockedReason ? { direct_write_blocked_reason: directWriteBlockedReason } : {}),
  };
}

// §3.3: the direct vault write and the articles_queue enqueue are owner-only side effects. A
// non-owner row is persisted and returned as "saved" with materialization.sync_status
// "canonical_only" — nothing is written to or queued for the owner's vault.
async function persistKnowledge({ repo, sourceUrl, title, summary, content, folder, filename, tags, channel, inputType, sourceType, obsidianPath, userId, external, overwriteId = null, ownerSideEffects = true }) {
  const input = {
    url: sourceUrl,
    title,
    tags,
    obsidianPath,
    summary,
    channel,
    content,
    sourceType,
    userId,
    external,
  };
  const savedRecord = overwriteId ? await repo.replaceOwned(overwriteId, input) : await repo.create(input);

  const markdown = buildKnowledgeMarkdown({
    id: savedRecord?.id || null,
    type: inputType === "note_clip" ? "note-clip" : "knowledge-item",
    title,
    summary,
    content,
    tags,
    source: sourceUrl,
    saved: new Date().toISOString().slice(0, 10),
    channel,
    sourceType,
    canonicalPath: obsidianPath,
  });
  if (!ownerSideEffects) {
    return { status: "saved", queueRecord: null, savedRecord, directWriteBlockedReason: "non_owner", canonicalOnly: true };
  }
  let status = "saved";
  let queueRecord = null;
  const { written, blockedReason: directWriteBlockedReason, outcome: directWriteOutcome, failure: directWriteFailure } = await tryDirectVaultWrite(obsidianPath, markdown);
  if (!written) {
    queueRecord = await repo.enqueue({ sourceUrl, title, summary, content: markdown, folder, filename, tags, inputType, channel, userId });
    status = "queued";
  }

  return { status, queueRecord, savedRecord, directWriteBlockedReason, directWriteOutcome, directWriteFailure };
}

async function recordKnowledgeLifecycle({ userId, savedRecord, channel, status, external }, deps) {
  if (!userId || !savedRecord?.id || !deps.reviewRepo || !deps.activityRepo) return null;
  const review = await enqueueKnowledgeReview({
    userId,
    knowledgeId: savedRecord.id,
    reason: `New ${channel} knowledge needs an action decision`,
    priority: 50,
  }, { repo: deps.reviewRepo });
  await deps.activityRepo.append({
    user_id: userId,
    event_type: "knowledge.captured",
    entity_type: "knowledge",
    entity_id: savedRecord.id,
    source_channel: channel,
    metadata: { status, external_id: external?.id ?? null },
  });
  return review;
}

// Without the owner's classification LLM a capture lands in the inbox untagged; the title of a
// plain note is its first line (the Reader shows the body anyway).
const NO_CLASSIFICATION = Object.freeze({ folder: "00-inbox", tags: [], one_line_summary: null });
function firstLineTitle(content) {
  const line = String(content || "").split(/\r?\n/).map((part) => part.trim()).find(Boolean) || "untitled";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

export async function saveKnowledge(payload, deps = {}) {
  const repo = deps.repo || createKnowledgeRepository();
  const extract = deps.extractContent || extractContent;
  const { type, content, channel, extracted: sharedExtracted, external } = payload;
  const userId = deps.userId || null;
  // §3.3 (P0-c): the synchronous classification/title LLM, the direct vault write and the queue
  // enqueue are the owner's side effects. Callers pass the gate; absent that it is derived from
  // OWNER_USER_ID, so a non-owner can never be classified or materialized by forgetting a flag.
  const ownerSideEffects = deps.ownerSideEffects ?? !isNonOwnerUser(userId);
  const classify = ownerSideEffects ? (deps.classifyContent || classifyContent) : async () => NO_CLASSIFICATION;
  const titleFor = ownerSideEffects ? (deps.generateTitle || generateTitle) : async (text) => firstLineTitle(text);
  // Request cancellation reaches the paid title/classification calls (not background grains).
  const signal = deps.signal;
  // Best-effort canonical-layer persistence (content_item / source_asset).
  // Optional dep: when absent (e.g. unit tests with a mock repo) it is skipped,
  // so the canonical write never runs unmocked against a real client in tests.
  const persistCanonical = deps.persistCanonical;
  // Background grain extraction (M2). Fire-and-forget after the content_item
  // exists — never awaited, never blocks or fails a save.
  const enrichGrains = deps.enrichGrains;
  // 2026-05-17 (design doc 33) — duplicate-handling strategy.
  // Default "auto" preserves legacy "return duplicate, reuse_existing".
  const strategy = payload.strategy || "auto";

  const existingExternal = external?.id && repo.getByExternalIdentity
    ? await repo.getByExternalIdentity({ userId, channel, externalId: external.id })
    : null;
  if (existingExternal) return buildDuplicateResult(existingExternal, content);

  if (type === "url") {
    if (isInternalUrl(content)) {
      return { error: "Invalid URL (internal address)", statusCode: 400 };
    }

    const existingRecord = await repo.getByUrl(content, { userId });
    let overwriteRecord = null;
    if (existingRecord) {
      // ── Strategy: skip ──────────────────────────────────────────────────
      // Caller explicitly wants nothing done on duplicate.
      if (strategy === "skip") {
        return {
          result: tagResult({
            ok: true,
            title: existingRecord?.title || content,
            folder: "",
            tags: existingRecord?.tags || [],
            status: "duplicate_skipped",
            obsidian_path: existingRecord?.obsidian_path || null,
            canonical: buildCanonicalMetadata({
              id: existingRecord?.id,
              sourceUrl: existingRecord?.url || content,
              obsidianPath: existingRecord?.obsidian_path,
              createdAt: existingRecord?.created_at,
              identity: safeDeriveIdentity({ title: existingRecord?.title, url: existingRecord?.url || content }),
            }),
            materialization: buildMaterializationMetadata({ status: "duplicate_skipped" }),
            duplicate: {
              behavior: "skipped",
              existing_id: existingRecord?.id || null,
              existing_obsidian_path: existingRecord?.obsidian_path || null,
              saved_at: existingRecord?.created_at || null,
            },
          }, "legacy_save", { source_url_fallback: !existingRecord?.url }),
        };
      }

      // ── Strategy: ask ───────────────────────────────────────────────────
      // Caller wants to render a UI prompt. Return enough metadata to
      // do that without a second round-trip; the caller then re-POSTs
      // with strategy: "overwrite" | "skip" once the user decides.
      if (strategy === "ask") {
        return {
          result: tagResult({
            ok: true,
            title: existingRecord?.title || content,
            folder: "",
            tags: existingRecord?.tags || [],
            status: "duplicate_needs_decision",
            obsidian_path: existingRecord?.obsidian_path || null,
            canonical: buildCanonicalMetadata({
              id: existingRecord?.id,
              sourceUrl: existingRecord?.url || content,
              obsidianPath: existingRecord?.obsidian_path,
              createdAt: existingRecord?.created_at,
              identity: safeDeriveIdentity({ title: existingRecord?.title, url: existingRecord?.url || content }),
            }),
            materialization: buildMaterializationMetadata({ status: "duplicate_needs_decision" }),
            duplicate: {
              behavior: "needs_decision",
              existing_id: existingRecord?.id || null,
              existing_title: existingRecord?.title || null,
              existing_obsidian_path: existingRecord?.obsidian_path || null,
              existing_url: existingRecord?.url || null,
              saved_at: existingRecord?.created_at || null,
              suggested_actions: ["overwrite", "skip"],
            },
          }, "legacy_save", { source_url_fallback: !existingRecord?.url }),
        };
      }

      // ── Strategy: overwrite ─────────────────────────────────────────────
      // Re-extract + re-classify + update the existing row in place.
      // Falls through to the normal save path below, then the persistence
      // layer will replace by ID rather than insert.
      if (strategy === "overwrite") {
        const oldPath = existingRecord.obsidian_path;
        if (oldPath != null && oldPath !== "" && (!safeRelativePath(oldPath) || !oldPath.endsWith(".md"))) {
          return { error: "Existing note path requires repair before overwrite", statusCode: 409 };
        }
        overwriteRecord = existingRecord;
        // Fall through to the extraction + persistence block below.
      } else {
        // ── Strategy: auto (default, LEGACY behavior) ─────────────────────
        return buildDuplicateResult(existingRecord, content);
      }
    }

    let extracted;
    if (sharedExtracted?.content && sharedExtracted.content.length > 50) {
      extracted = {
        title: sharedExtracted.title || content,
        content: sharedExtracted.content,
        source_type: "webpage",
      };
    } else if (sharedExtracted?.title && sharedExtracted.title !== content) {
      extracted = deps.preExtracted ?? await extract(content);
      if (extracted.source_type === "bookmark") extracted.title = sharedExtracted.title;
    } else {
      // preExtracted: the channel import already ran this extraction and found no body.
      extracted = deps.preExtracted ?? await extract(content);
    }

    const classification = await classify({ title: extracted.title, content: extracted.content }, { signal, userId });
    const proposedFolder = extracted.source_type === "bookmark" && classification.folder !== "00-inbox"
      ? "00-inbox"
      : classification.folder;
    const tags = classification.tags;
    const summary = classification.one_line_summary;
    const { folder, filename, obsidianPath } = capturePath(extracted.title, proposedFolder, overwriteRecord?.obsidian_path);
    const { status, queueRecord, savedRecord, directWriteBlockedReason, directWriteOutcome, directWriteFailure, canonicalOnly } = await persistKnowledge({
      repo,
      sourceUrl: content,
      title: extracted.title,
      summary,
      content: extracted.content,
      folder,
      filename,
      tags,
      channel,
      overwriteId: overwriteRecord?.id || null,
      inputType: "article",
      sourceType: extracted.source_type,
      obsidianPath,
      userId,
      external,
      ownerSideEffects,
    });

    // Fail-soft: lifecycle tables arrive with migration 0012. A canonical
    // save must succeed even when review/activity recording is unavailable.
    let review = null;
    try {
      review = await recordKnowledgeLifecycle({
        userId,
        savedRecord,
        channel,
        status,
        external,
      }, deps);
    } catch (err) {
      console.warn("[save] lifecycle recording skipped:", err.message);
    }

    const urlIdentity = safeDeriveIdentity({ title: extracted.title, url: content, content: extracted.content });
    const urlCanonicalRecord = persistCanonical
      ? await persistCanonical({
          identity: urlIdentity,
          title: extracted.title,
          url: content,
          content: extracted.content,
          channel,
          sourceType: extracted.source_type,
          savedUrlId: savedRecord?.id || null,
        })
      : null;

    if (enrichGrains && urlCanonicalRecord?.contentItemId) {
      enrichGrains({ contentItemId: urlCanonicalRecord.contentItemId, title: extracted.title, content: extracted.content })
        .catch((e) => console.error("[save] grain bg error:", e.message));
    }

    return {
      result: tagResult({
        ok: true,
        title: extracted.title,
        folder,
        tags,
        status,
        obsidian_path: obsidianPath,
        canonical: buildCanonicalMetadata({
          id: savedRecord?.id,
          sourceUrl: savedRecord?.url || content,
          obsidianPath: savedRecord?.obsidian_path || obsidianPath,
          createdAt: savedRecord?.created_at || null,
          externalId: savedRecord?.external_id || external?.id,
          identity: urlIdentity,
          canonicalRecord: urlCanonicalRecord,
        }),
        lifecycle: {
          corpus_state: savedRecord?.corpus_state || "pending",
          action_state: savedRecord?.action_state || "pending",
          review_status: review?.status || "pending",
        },
        materialization: buildMaterializationMetadata({
          status,
          queueId: queueRecord?.id || null,
          directWriteBlockedReason,
          directWriteOutcome,
          directWriteFailure,
          canonicalOnly,
        }),
        duplicate: null,
      }, "legacy_save", { source_url_fallback: !savedRecord?.url, external_id_fallback: !savedRecord?.external_id && Boolean(external?.id) }),
    };
  }

  const title = await titleFor(content, { signal, userId });
  const classification = await classify({ title, content }, { signal, userId });
  const proposedFolder = classification.folder;
  const tags = classification.tags;
  const summary = classification.one_line_summary;
  const { folder, filename, obsidianPath } = capturePath(title, proposedFolder);
  const { status, queueRecord, savedRecord, directWriteBlockedReason, directWriteOutcome, directWriteFailure, canonicalOnly } = await persistKnowledge({
    repo,
    sourceUrl: null,
    title,
    summary,
    content,
    folder,
    filename,
    tags,
    channel,
    inputType: "note_clip",
    sourceType: "note_clip",
    obsidianPath,
    userId,
    external,
    ownerSideEffects,
  });

  // Fail-soft: lifecycle tables arrive with migration 0012. A canonical
  // save must succeed even when review/activity recording is unavailable.
  let review = null;
  try {
    review = await recordKnowledgeLifecycle({
      userId,
      savedRecord,
      channel,
      status,
      external,
    }, deps);
  } catch (err) {
    console.warn("[save] lifecycle recording skipped:", err.message);
  }

  const noteIdentity = safeDeriveIdentity({ title, content });
  const noteCanonicalRecord = persistCanonical
    ? await persistCanonical({
        identity: noteIdentity,
        title,
        url: null,
        content,
        channel,
        sourceType: "note_clip",
        savedUrlId: savedRecord?.id || null,
      })
    : null;

  if (enrichGrains && noteCanonicalRecord?.contentItemId) {
    enrichGrains({ contentItemId: noteCanonicalRecord.contentItemId, title, content })
      .catch((e) => console.error("[save] grain bg error:", e.message));
  }

  return {
    result: tagResult({
      ok: true,
      title,
      folder,
      tags,
      status,
      obsidian_path: obsidianPath,
      canonical: buildCanonicalMetadata({
        id: savedRecord?.id,
        sourceUrl: savedRecord?.url || null,
        obsidianPath: savedRecord?.obsidian_path || obsidianPath,
        createdAt: savedRecord?.created_at || null,
        externalId: savedRecord?.external_id || external?.id,
        identity: noteIdentity,
        canonicalRecord: noteCanonicalRecord,
      }),
      lifecycle: {
        corpus_state: savedRecord?.corpus_state || "pending",
        action_state: savedRecord?.action_state || "pending",
        review_status: review?.status || "pending",
      },
      materialization: buildMaterializationMetadata({
        status,
        queueId: queueRecord?.id || null,
        directWriteBlockedReason,
        directWriteOutcome,
        directWriteFailure,
        canonicalOnly,
      }),
      duplicate: null,
    }, "legacy_save", { external_id_fallback: !savedRecord?.external_id && Boolean(external?.id) }),
  };
}
