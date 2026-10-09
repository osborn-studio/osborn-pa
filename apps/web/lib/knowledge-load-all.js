// lib/knowledge-load-all.js
// One-shot browser bulk-cache for OSBORN Knowledge.
// Design rationale: docs/osborn-pa-cloud/28_KNOWLEDGE_LOAD_ALL_DESIGN.md.
//
// Two stages:
//   1. enumerate — paginate /api/knowledge-list to fetch all article
//      metadata, bulk-upsert into IDB.
//   2. content — for every article whose IDB row lacks a `_content`
//      blob, fetch /api/knowledge-content?id=… and cache it.
//
// Idempotent. Concurrency pool of 4 keeps Supabase + Vercel under
// sane load. Stateless — caller owns UI state via onProgress.
//
// Designed to be vitest-importable: knowledgeRepo and fetch are both
// injectable so unit tests can verify the network shape without
// hitting Notion/Supabase or touching real IndexedDB.

import defaultKnowledgeRepo from './local/repos/knowledge';
import { getScopeUserId } from './local/scope.js';
import { ensureScope } from './local/session-scope.js';

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_CONCURRENCY = 4;

/**
 * @typedef {Object} LoadAllResult
 * @property {number} total      total active articles in cloud
 * @property {number} cached     count whose `_content` was already in IDB
 * @property {number} fetched    count whose body was downloaded this run
 * @property {number} errors     per-article failures (run still completed)
 * @property {string} [lastError] last error message, if any
 */

/**
 * @param {Object} opts
 * @param {string} opts.inboxToken           Optional legacy Bearer token; same-origin session cookies otherwise
 * @param {(p:Object)=>void} [opts.onProgress] called repeatedly during the run
 * @param {Function} [opts.fetchImpl]        defaults to global.fetch
 * @param {Object}   [opts.repoImpl]         defaults to knowledgeRepo
 * @param {number}   [opts.pageSize]
 * @param {number}   [opts.concurrency]
 * @returns {Promise<LoadAllResult>}
 */
export async function loadAllArticles({
  inboxToken,
  onProgress,
  fetchImpl,
  repoImpl,
  pageSize = DEFAULT_PAGE_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  await ensureScope(); // the account must be known before anything is fetched or cached (I10)
  const requester = getScopeUserId(); // the account this load belongs to
  const fetchFn = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchFn) {
    const err = new Error('no fetch available in this environment');
    err.code = 'no_fetch';
    throw err;
  }
  const repo = repoImpl || defaultKnowledgeRepo;
  const headers = {
    'Content-Type': 'application/json',
    ...(inboxToken ? { Authorization: `Bearer ${inboxToken}` } : {}),
  };
  const emit = (payload) => {
    try { onProgress && onProgress(payload); } catch { /* listener errors are not fatal */ }
  };

  // ── Stage 1: enumerate ────────────────────────────────────────────────────
  emit({ phase: 'enumerate', loaded: 0, total: null });
  const allArticles = [];
  let page = 1;
  let cloudTotal = null;
  // We deliberately do NOT pass ?status=archived — the bulk cache mirrors
  // what the user sees in the list view (active only).
  while (true) {
    const res = await fetchFn(`/api/knowledge-list?page=${page}&limit=${pageSize}`, { headers });
    if (!res.ok) {
      const err = new Error(`knowledge-list failed: HTTP ${res.status}`);
      err.code = 'list_failed';
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    if (cloudTotal === null) cloudTotal = data.total ?? null;
    const batch = Array.isArray(data.articles) ? data.articles : [];
    allArticles.push(...batch);
    emit({ phase: 'enumerate', loaded: allArticles.length, total: cloudTotal ?? allArticles.length });
    if (batch.length === 0) break;
    if (cloudTotal !== null && allArticles.length >= cloudTotal) break;
    page += 1;
    // Safety: don't loop forever even if the server lies about counts.
    if (page > 10000) break;
  }

  // Upsert metadata into IDB so the list view is fresh even if the user
  // had a stale snapshot.
  if (getScopeUserId() !== requester) throw new Error('ACCOUNT_CHANGED'); // never cache under another account
  try { await repo.replaceArticles(allArticles, { userId: requester }); }
  catch { /* IDB failure isn't fatal — content stage still tries to write */ }

  // ── Stage 2: fetch missing content ────────────────────────────────────────
  const allIds = allArticles.map((a) => a.id).filter(Boolean);
  const missing = [];
  for (const id of allIds) {
    let cached = null;
    try { cached = await repo.getCachedArticleContent(id); } catch { /* treat as missing */ }
    if (!cached) missing.push(id);
  }
  const cachedCount = allIds.length - missing.length;
  emit({ phase: 'content', loaded: 0, total: missing.length, totalAll: allIds.length, cached: cachedCount });

  let done = 0;
  let errors = 0;
  let lastError = null;

  const queue = [...missing];
  const work = async () => {
    while (queue.length > 0) {
      const id = queue.shift();
      if (!id) break;
      try {
        const res = await fetchFn(`/api/knowledge-content?id=${id}`, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (getScopeUserId() !== requester) throw new Error('ACCOUNT_CHANGED');
        if (data && data.content) {
          await repo.setArticleContent(id, data.content, { userId: requester });
        }
      } catch (err) {
        errors += 1;
        lastError = err.message;
      }
      done += 1;
      emit({ phase: 'content', loaded: done, total: missing.length, totalAll: allIds.length, cached: cachedCount });
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, missing.length || 1));
  await Promise.all(Array.from({ length: workerCount }, work));

  const result = {
    total: allIds.length,
    cached: cachedCount,
    fetched: done - errors,
    errors,
    ...(lastError ? { lastError } : {}),
  };
  emit({ phase: 'done', ...result });
  return result;
}
