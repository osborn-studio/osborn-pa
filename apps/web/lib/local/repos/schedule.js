// apps/web/lib/local/repos/schedule.js
// L1 read cache for the Schedule tab.
// Used by:
//   - components/DailyScheduleView.jsx (per-date)
//   - components/WeekScheduleView.jsx  (date range)
//   - components/WeekGridView.jsx      (date range)
// Server today is /api/notion-schedule; Phase C+ migrates the canonical
// truth into Supabase. Cache shape stays the same.

import { safeRead, safeWrite, stampSync } from './_helpers.js';

const ENTITY = 'schedule';

/**
 * Read events whose date falls in [from, to] inclusive. Returns [] if the
 * DB is missing or no rows match.
 *
 * @param {object} range
 * @param {string} range.from  ISO date YYYY-MM-DD
 * @param {string} range.to    ISO date YYYY-MM-DD
 */
export async function getCachedRange({ from, to } = {}) {
  if (!from || !to) return [];
  return safeRead(async (db) => {
    const rows = await db
      .table('schedule')
      .where('date')
      .between(from, to, true, true)
      .toArray();
    rows.sort(orderByDateThenStart);
    return rows;
  }, []);
}

/**
 * Read a single date's events.
 */
export async function getCachedDate(date) {
  if (!date) return [];
  return safeRead(async (db) => {
    const rows = await db.table('schedule').where('date').equals(date).toArray();
    rows.sort(orderByDateThenStart);
    return rows;
  }, []);
}

/**
 * Replace the cache slice for a date range. Rows in [from, to] not present
 * in `events` are dropped; rows outside the range are untouched.
 *
 * @param {Array<object>} events
 * @param {object} range
 */
export async function replaceRange(events, { from, to, userId } = {}) {
  if (!Array.isArray(events)) return;
  // `userId` (optional): the account the range was fetched for (write bound to its database).
  await safeWrite(async (db) => {
    if (from && to) {
      const stale = await db
        .table('schedule')
        .where('date')
        .between(from, to, true, true)
        .primaryKeys();
      if (stale.length) await db.table('schedule').bulkDelete(stale);
    }
    if (events.length > 0) {
      await db.table('schedule').bulkPut(
        events.map((e) => ({ ...e, _cachedAt: new Date().toISOString() })),
      );
    }
  }, { userId });
  await stampSync(ENTITY, { from: from || null, to: to || null }, { userId });
}

/**
 * Replace the cache slice for a single date.
 */
export async function replaceDate(events, date, { userId } = {}) {
  if (!date) return;
  await replaceRange(events, { from: date, to: date, userId });
}

/**
 * Patch one event in the cache (e.g. after PATCH /api/notion-schedule succeeds).
 */
export async function patchEvent(id, patch) {
  if (!id || !patch) return;
  await safeWrite(async (db) => {
    const cur = await db.table('schedule').get(id);
    if (!cur) return;
    await db.table('schedule').put({ ...cur, ...patch });
  });
}

/**
 * Drop one event (e.g. after a delete reschedule action).
 */
export async function removeEvent(id) {
  if (!id) return;
  await safeWrite(async (db) => {
    await db.table('schedule').delete(id);
  });
}

function orderByDateThenStart(a, b) {
  const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
  if (dateCmp !== 0) return dateCmp;
  if (!a.timeStart && !b.timeStart) return 0;
  if (!a.timeStart) return 1;
  if (!b.timeStart) return -1;
  return a.timeStart.localeCompare(b.timeStart);
}

export const scheduleRepo = {
  getCachedRange,
  getCachedDate,
  replaceRange,
  replaceDate,
  patchEvent,
  removeEvent,
};

export default scheduleRepo;
