// apps/web/lib/local/repos/goal.js
// L1 read cache for Goal Board (components/GoalBoard.jsx via TideCalendar.jsx).
// Phase A: cache the full goal list (active + archived). PA Cloud/Supabase
// remains authoritative; Notion is only a compatibility mirror.

import { safeRead, safeWrite, stampSync } from './_helpers.js';
import { getScopeUserId } from '../scope.js';

const ENTITY = 'goals';

/**
 * Read all cached goals as one array. Returns [] when DB unavailable.
 *
 * @returns {Promise<Array<object>>}
 */
export async function getCachedGoals() {
  return safeRead(async (db) => db.table('goals').toArray(), []);
}

/**
 * Replace the cached goal set with a full snapshot. We treat the response of
 * GET /api/life/goals as authoritative — anything not in the snapshot is
 * stale and should be dropped.
 *
 * @param {Array<object>} goals
 */
export async function replaceGoals(goals, { userId } = {}) {
  if (!Array.isArray(goals)) return;
  // `userId` (optional): the account the snapshot was fetched for; the write is
  // bound to that account's database even if the scope changed meanwhile.
  await safeWrite(async (db) => {
    await db.table('goals').clear();
    if (goals.length > 0) {
      await db.table('goals').bulkPut(
        goals.map((g) => ({ ...g, _cachedAt: new Date().toISOString() })),
      );
    }
  }, { userId });
  if (!userId || userId === getScopeUserId()) await stampSync(ENTITY, { count: goals.length });
}

/**
 * Apply a patch to a single goal in the cache. Used after PATCH succeeds so
 * the UI does not need to wait for a full refetch round-trip to update IDB.
 */
export async function patchGoalCache(id, patch) {
  if (!id || !patch) return;
  await safeWrite(async (db) => {
    const cur = await db.table('goals').get(id);
    if (!cur) return;
    await db.table('goals').put({ ...cur, ...patch });
  });
}

export const goalRepo = {
  getCachedGoals,
  replaceGoals,
  patchGoalCache,
};

export default goalRepo;
