// apps/web/lib/local/repos/knowledge.js
// L1 read cache for the Knowledge tab (apps/web/app/knowledge/page.js).
// Phase A: stale-while-revalidate. Server still owns authoritative filter +
// pagination. Cache is best-effort and degrades to "show whatever we have"
// when offline.

import { getDb } from '../db.js';
import { safeRead, safeWrite, stampSync, bulkUpsert } from './_helpers.js';

const ENTITY = 'knowledge';

/**
 * Best-effort offline filter over cached articles. When the user is online,
 * the network response replaces UI state — this only paints first frame.
 *
 * @param {object} filters
 * @param {string=} filters.folder
 * @param {string=} filters.tag
 * @param {string=} filters.status   one of: '', 'unread', 'read', 'starred'
 * @param {string=} filters.q
 * @returns {Promise<{articles: any[], filters: {tags: string[], folders: string[]}}>}
 */
export async function getCachedArticles(filters = {}) {
  return safeRead(async (db) => {
    let rows = await db.table('knowledge').toArray();
    if (filters.folder) {
      rows = rows.filter((a) => (a.obsidian_path || '').startsWith(`${filters.folder}/`));
    }
    if (filters.tag) {
      rows = rows.filter((a) => Array.isArray(a.tags) && a.tags.includes(filters.tag));
    }
    if (filters.status === 'unread') rows = rows.filter((a) => !a.read_at);
    else if (filters.status === 'read') rows = rows.filter((a) => !!a.read_at);
    else if (filters.status === 'starred') rows = rows.filter((a) => !!a.starred_at);
    if (filters.q) {
      const needle = String(filters.q).toLowerCase();
      rows = rows.filter((a) =>
        (a.title || '').toLowerCase().includes(needle)
        || (a.summary || '').toLowerCase().includes(needle),
      );
    }
    rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const tagSet = new Set();
    const folderSet = new Set();
    for (const a of rows) {
      (a.tags || []).forEach((t) => tagSet.add(t));
      const folder = (a.obsidian_path || '').split('/')[0];
      if (folder) folderSet.add(folder);
    }
    return {
      articles: rows,
      filters: {
        tags: [...tagSet].sort(),
        folders: [...folderSet].sort(),
      },
    };
  }, { articles: [], filters: { tags: [], folders: [] } });
}

/**
 * Replace cache with a fresh server snapshot. We do NOT clear the table
 * because the server response is paginated — clearing would lose data from
 * other filter slices. Instead we upsert and trust ids.
 *
 * @param {Array<object>} articles
 */
export async function replaceArticles(articles, { userId } = {}) {
  if (!Array.isArray(articles) || articles.length === 0) return;
  // `userId` (optional): the account the snapshot was fetched for; the write is
  // bound to that account's database even if the scope changed meanwhile (I10).
  await bulkUpsert('knowledge', articles, { userId });
  await stampSync(ENTITY, {}, { userId });
}

/**
 * Apply a single article patch (e.g. mark read/unread/star) to the cache.
 * Used by toggleRead / toggleStar. Best-effort; failures swallowed.
 */
export async function patchArticle(id, patch) {
  if (!id || !patch) return;
  await safeWrite(async (db) => {
    const cur = await db.table('knowledge').get(id);
    if (!cur) return;
    await db.table('knowledge').put({ ...cur, ...patch });
  });
}

/**
 * Cache the rendered content blob for an article. Used by
 * /api/knowledge-content responses so re-opening the same article offline
 * shows the body.
 */
export async function setArticleContent(id, content, { userId } = {}) {
  if (!id) return;
  await safeWrite(async (db) => {
    const cur = (await db.table('knowledge').get(id)) || { id };
    await db.table('knowledge').put({ ...cur, _content: content });
  }, { userId });
}

/**
 * Read cached content for an article (returns null when missing).
 */
export async function getCachedArticleContent(id) {
  if (!id) return null;
  return safeRead(async (db) => {
    const row = await db.table('knowledge').get(id);
    return row?._content || null;
  }, null);
}

/**
 * Drop one article from the cache (e.g. after archive).
 */
export async function removeArticle(id) {
  if (!id) return;
  await safeWrite(async (db) => {
    await db.table('knowledge').delete(id);
  });
}

export const knowledgeRepo = {
  getCachedArticles,
  replaceArticles,
  patchArticle,
  setArticleContent,
  getCachedArticleContent,
  removeArticle,
};

export default knowledgeRepo;
