// __tests__/local-cache.test.js
// Phase A coverage for the L1 IndexedDB read cache:
//   - db.js opens schema v1 with the five expected stores
//   - knowledge / goal / schedule repos round-trip data through fake IDB
//   - outbox table accepts entries (Phase B will populate it; we just verify
//     the v1 schema is ready)
// No real network calls.

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Dexie from 'dexie';

import {
  DB_VERSION,
  USER_STORES,
  getDb,
  readSyncState,
  writeSyncState,
  _resetDbSingletonForTests,
} from '../lib/local/db.js';
import knowledgeRepo from '../lib/local/repos/knowledge.js';
import goalRepo from '../lib/local/repos/goal.js';
import scheduleRepo from '../lib/local/repos/schedule.js';
import { dbName, setScope, _resetScopeForTests } from '../lib/local/scope.js';

// Caches live in the signed-in user's database (design §3.7).
const USER = '11111111-1111-4111-8111-111111111111';
const DB_NAME = dbName(USER);
const STORES = USER_STORES;
async function freshDb() {
  _resetDbSingletonForTests();
  _resetScopeForTests();
  setScope({ userId: USER, verified: true });
  await Dexie.delete(DB_NAME);
}

beforeEach(async () => {
  await freshDb();
});

afterEach(async () => {
  const db = getDb();
  if (db) db.close();
  await freshDb();
});

describe('lib/local/db.js — schema v1', () => {
  it('opens the database with the expected stores', async () => {
    const db = getDb();
    expect(db).toBeTruthy();
    await db.open();
    expect(db.verno).toBe(DB_VERSION);
    const tableNames = db.tables.map((t) => t.name).sort();
    expect(tableNames).toEqual(Object.keys(STORES).sort());
  });

  it('persists sync_state via readSyncState/writeSyncState helpers', async () => {
    expect(await readSyncState('knowledge')).toEqual({
      entity: 'knowledge',
      last_pulled_at: null,
      cursor: null,
    });
    await writeSyncState('knowledge', { last_pulled_at: '2026-05-10T00:00:00.000Z', count: 7 });
    const got = await readSyncState('knowledge');
    expect(got.entity).toBe('knowledge');
    expect(got.last_pulled_at).toBe('2026-05-10T00:00:00.000Z');
    expect(got.count).toBe(7);
  });

  it('outbox table accepts entries with auto-incrementing seq (Phase B-ready)', async () => {
    const db = getDb();
    await db.open();
    const seq1 = await db.table('outbox').add({
      entity: 'schedule',
      op: 'patch',
      ref_id: 'evt-1',
      payload_hash: 'abc',
      attempts: 0,
      status: 'pending',
    });
    const seq2 = await db.table('outbox').add({
      entity: 'goals',
      op: 'patch',
      ref_id: 'goal-1',
      payload_hash: 'def',
      attempts: 0,
      status: 'pending',
    });
    expect(seq2).toBeGreaterThan(seq1);
    const all = await db.table('outbox').toArray();
    expect(all).toHaveLength(2);
    expect(all.map((r) => r.entity).sort()).toEqual(['goals', 'schedule']);
  });
});

describe('repos/knowledge.js', () => {
  it('returns empty articles + empty filter facets on cold cache', async () => {
    const got = await knowledgeRepo.getCachedArticles();
    expect(got.articles).toEqual([]);
    expect(got.filters).toEqual({ tags: [], folders: [] });
  });

  it('replaceArticles upserts rows and stamps sync_state', async () => {
    const items = [
      { id: 'a1', title: 'Hello', tags: ['ai'], obsidian_path: '05-knowledge/h.md', created_at: '2026-05-01' },
      { id: 'a2', title: 'World', tags: ['life'], obsidian_path: '06-osborn/w.md', created_at: '2026-05-02', read_at: '2026-05-03' },
    ];
    await knowledgeRepo.replaceArticles(items);
    const got = await knowledgeRepo.getCachedArticles();
    expect(got.articles.map((a) => a.id).sort()).toEqual(['a1', 'a2']);
    expect(got.filters.tags).toEqual(['ai', 'life']);
    expect(got.filters.folders).toEqual(['05-knowledge', '06-osborn']);
    const state = await readSyncState('knowledge');
    expect(state.last_pulled_at).toBeTruthy();
  });

  it('best-effort filter narrows results by status/folder/tag/q', async () => {
    await knowledgeRepo.replaceArticles([
      { id: 'a1', title: 'AI weekly', summary: 'about transformers', tags: ['ai'], obsidian_path: '05-knowledge/a.md' },
      { id: 'a2', title: 'Garden notes', summary: 'tomatoes', tags: ['life'], obsidian_path: '06-osborn/g.md', read_at: '2026-05-01' },
      { id: 'a3', title: 'Starred classic', tags: ['ai'], obsidian_path: '05-knowledge/c.md', starred_at: '2026-05-02' },
    ]);

    const byFolder = await knowledgeRepo.getCachedArticles({ folder: '05-knowledge' });
    expect(byFolder.articles.map((a) => a.id).sort()).toEqual(['a1', 'a3']);

    const byTag = await knowledgeRepo.getCachedArticles({ tag: 'life' });
    expect(byTag.articles.map((a) => a.id)).toEqual(['a2']);

    const unread = await knowledgeRepo.getCachedArticles({ status: 'unread' });
    expect(unread.articles.map((a) => a.id).sort()).toEqual(['a1', 'a3']);

    const starred = await knowledgeRepo.getCachedArticles({ status: 'starred' });
    expect(starred.articles.map((a) => a.id)).toEqual(['a3']);

    const search = await knowledgeRepo.getCachedArticles({ q: 'tomato' });
    expect(search.articles.map((a) => a.id)).toEqual(['a2']);
  });

  it('patchArticle updates one row, removeArticle drops it', async () => {
    await knowledgeRepo.replaceArticles([
      { id: 'a1', title: 'A', tags: [] },
      { id: 'a2', title: 'B', tags: [] },
    ]);
    await knowledgeRepo.patchArticle('a1', { read_at: '2026-05-10T00:00:00Z' });
    const after = await knowledgeRepo.getCachedArticles();
    const a1 = after.articles.find((a) => a.id === 'a1');
    expect(a1.read_at).toBe('2026-05-10T00:00:00Z');

    await knowledgeRepo.removeArticle('a2');
    const after2 = await knowledgeRepo.getCachedArticles();
    expect(after2.articles.map((a) => a.id)).toEqual(['a1']);
  });

  it('caches and returns article body via setArticleContent / getCachedArticleContent', async () => {
    await knowledgeRepo.replaceArticles([{ id: 'a1', title: 'A', tags: [] }]);
    expect(await knowledgeRepo.getCachedArticleContent('a1')).toBeNull();
    await knowledgeRepo.setArticleContent('a1', '# hello\nbody');
    expect(await knowledgeRepo.getCachedArticleContent('a1')).toBe('# hello\nbody');
  });
});

describe('repos/goal.js', () => {
  it('replaceGoals overwrites the full set; subsequent read returns the new snapshot', async () => {
    await goalRepo.replaceGoals([
      { id: 'g1', text: 'first', column: 'today', done: false },
      { id: 'g2', text: 'second', column: 'this_week', done: false },
    ]);
    let got = await goalRepo.getCachedGoals();
    expect(got.map((g) => g.id).sort()).toEqual(['g1', 'g2']);

    await goalRepo.replaceGoals([{ id: 'g3', text: 'fresh', column: 'tomorrow', done: false }]);
    got = await goalRepo.getCachedGoals();
    expect(got.map((g) => g.id)).toEqual(['g3']); // g1/g2 dropped — full snapshot semantic
  });

  it('patchGoalCache updates one goal in place', async () => {
    await goalRepo.replaceGoals([{ id: 'g1', text: 't', column: 'today', done: false }]);
    await goalRepo.patchGoalCache('g1', { done: true, doneAt: '2026-05-10' });
    const got = await goalRepo.getCachedGoals();
    expect(got[0].done).toBe(true);
    expect(got[0].doneAt).toBe('2026-05-10');
  });
});

describe('repos/schedule.js', () => {
  const week = [
    { id: 'e1', date: '2026-05-09', timeStart: '09:00', timeEnd: '10:00', title: 'Sat AM' },
    { id: 'e2', date: '2026-05-10', timeStart: '08:30', timeEnd: '09:30', title: 'Sun AM' },
    { id: 'e3', date: '2026-05-10', timeStart: '14:00', timeEnd: '15:00', title: 'Sun PM' },
    { id: 'e4', date: '2026-05-11', timeStart: '11:00', timeEnd: '12:00', title: 'Mon' },
  ];

  it('replaceRange + getCachedRange round-trips and sorts by date/timeStart', async () => {
    await scheduleRepo.replaceRange(week, { from: '2026-05-09', to: '2026-05-11' });
    const got = await scheduleRepo.getCachedRange({ from: '2026-05-09', to: '2026-05-11' });
    expect(got.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
  });

  it('getCachedRange returns [] when from/to missing', async () => {
    expect(await scheduleRepo.getCachedRange({})).toEqual([]);
  });

  it('replaceRange drops stale rows in the same window but leaves outside rows alone', async () => {
    await scheduleRepo.replaceRange(week, { from: '2026-05-09', to: '2026-05-11' });
    // Replace only sun (10) with a new event; sat (09) and mon (11) should stay.
    await scheduleRepo.replaceRange(
      [{ id: 'e2b', date: '2026-05-10', timeStart: '07:00', timeEnd: '08:00', title: 'Sun new' }],
      { from: '2026-05-10', to: '2026-05-10' },
    );
    const sat = await scheduleRepo.getCachedDate('2026-05-09');
    const sun = await scheduleRepo.getCachedDate('2026-05-10');
    const mon = await scheduleRepo.getCachedDate('2026-05-11');
    expect(sat.map((e) => e.id)).toEqual(['e1']);
    expect(sun.map((e) => e.id)).toEqual(['e2b']);
    expect(mon.map((e) => e.id)).toEqual(['e4']);
  });

  it('replaceDate is a single-day shortcut over replaceRange', async () => {
    await scheduleRepo.replaceDate(
      [{ id: 'x1', date: '2026-05-12', timeStart: '06:00', timeEnd: '07:00' }],
      '2026-05-12',
    );
    const got = await scheduleRepo.getCachedDate('2026-05-12');
    expect(got.map((e) => e.id)).toEqual(['x1']);
  });

  it('patchEvent applies changes; removeEvent deletes', async () => {
    await scheduleRepo.replaceRange(week, { from: '2026-05-09', to: '2026-05-11' });
    await scheduleRepo.patchEvent('e3', { title: 'Sun PM updated', done: true });
    const got = await scheduleRepo.getCachedDate('2026-05-10');
    const e3 = got.find((e) => e.id === 'e3');
    expect(e3.title).toBe('Sun PM updated');
    expect(e3.done).toBe(true);

    await scheduleRepo.removeEvent('e1');
    const sat = await scheduleRepo.getCachedDate('2026-05-09');
    expect(sat).toEqual([]);
  });
});
