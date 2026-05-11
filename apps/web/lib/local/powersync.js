// apps/web/lib/local/powersync.js
// Phase E-4 — @powersync/web client wiring (shadow mode).
//
// Status: half-wired. PowerSync runs in PARALLEL with Dexie when the flag
// is on. The existing repos still read from Dexie; this module just opens
// the PowerSync connection so we can verify replication end-to-end before
// Phase E-5 swaps the repos over.
//
// Why shadow mode:
//   * Zero risk to production — current users keep their Dexie cache and
//     the UI behaviour is unchanged.
//   * We can watch the PowerSync SQLite locally (`powersync_<id>.db` in
//     the browser's OPFS) and confirm rows land before trusting it as
//     the read path.
//   * If sync misbehaves we just flip NEXT_PUBLIC_POWERSYNC_ENABLED back
//     to false; nothing user-visible breaks.
//
// SSR safety: this whole module is intentionally client-only. The schema
// import has zero side effects, but `getPowerSync()` must only run in the
// browser. PowerSyncBoot.jsx guards with `typeof window !== 'undefined'`.

import { column, PowerSyncDatabase, Schema, Table } from '@powersync/web';
import { POWERSYNC_TOKEN_ENDPOINT, getPowerSyncUrl, hasPowerSyncConfig } from './powersync-config.js';

// ── Schema ──────────────────────────────────────────────────────────────────
// Mirror only the columns we actually read in the UI today. PowerSync
// silently persists any other columns the server includes — the schema
// just declares the typed projection for SQL queries.

const saved_urls = new Table({
  url: column.text,
  title: column.text,
  summary: column.text,
  content: column.text,
  tags: column.text,                 // JSON-encoded array; we parse on read
  obsidian_path: column.text,
  channel: column.text,
  source_type: column.text,
  read_at: column.text,              // ISO timestamp
  starred_at: column.text,
  archived_at: column.text,
  created_at: column.text,
});

const goals = new Table({
  title: column.text,
  description: column.text,
  column_name: column.text,
  horizon: column.text,
  status: column.text,
  done: column.integer,              // PowerSync SQLite stores bool as 0/1
  done_at: column.text,
  archived: column.integer,
  archived_at: column.text,
  due_at: column.text,
  target_date: column.text,
  timezone: column.text,
  source_channel: column.text,
  notion_page_id: column.text,
  notes: column.text,
  created_at: column.text,
  updated_at: column.text,
});

const calendar_events = new Table({
  title: column.text,
  description: column.text,
  date: column.text,
  start_at: column.text,
  end_at: column.text,
  timezone: column.text,
  category: column.text,
  event_type: column.text,
  status: column.text,
  done: column.integer,
  notes: column.text,
  source_channel: column.text,
  notion_page_id: column.text,
  created_at: column.text,
  updated_at: column.text,
});

export const AppSchema = new Schema({ saved_urls, goals, calendar_events });

// ── Connector ───────────────────────────────────────────────────────────────
// PowerSync calls `fetchCredentials()` whenever it needs to (re)open the
// stream. `uploadData()` is left as a no-op — Phase E-4 is read-only
// shadow mode; writes still go through the existing /api/* routes and
// the outbox. Phase E-5 will wire writes through PowerSync's CRUD queue.

class HumanerConnector {
  async fetchCredentials() {
    const res = await fetch(POWERSYNC_TOKEN_ENDPOINT, {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`powersync token endpoint ${res.status}: ${text}`);
    }
    const body = await res.json();
    if (!body.token || !body.endpoint) {
      throw new Error('powersync token endpoint returned invalid payload');
    }
    return {
      endpoint: body.endpoint,
      token: body.token,
    };
  }

  async uploadData() {
    // Intentionally empty for Phase E-4 (shadow mode). Phase E-5 reads
    // `db.getCrudBatch()` here and POSTs to /api/sync/upload.
  }
}

// ── Singleton ───────────────────────────────────────────────────────────────

let _db = null;
let _connecting = null;
let _failed = false;

export function getPowerSync() {
  if (_failed) return null;
  if (_db) return _db;
  if (typeof window === 'undefined') return null;
  if (!hasPowerSyncConfig()) return null;

  try {
    _db = new PowerSyncDatabase({
      schema: AppSchema,
      database: { dbFilename: 'osborn_pa_powersync.db' },
    });
    return _db;
  } catch (err) {
    _failed = true;
    if (typeof console !== 'undefined') {
      console.warn('[powersync] init failed:', err?.message || err);
    }
    return null;
  }
}

/**
 * Idempotent: callers may invoke this on every page mount; if a connect
 * is already in flight or completed, the existing promise is reused.
 *
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function ensurePowerSyncConnected() {
  if (typeof window === 'undefined') {
    return { ok: false, reason: 'ssr' };
  }
  if (!hasPowerSyncConfig()) {
    return { ok: false, reason: 'disabled-or-not-configured' };
  }
  const db = getPowerSync();
  if (!db) {
    return { ok: false, reason: 'init-failed' };
  }
  if (_connecting) return _connecting;
  _connecting = (async () => {
    try {
      await db.init();
      await db.connect(new HumanerConnector());
      return { ok: true };
    } catch (err) {
      console.warn('[powersync] connect failed:', err?.message || err);
      return { ok: false, reason: 'connect-failed', error: String(err?.message || err) };
    }
  })();
  return _connecting;
}

/**
 * Test helper — drop the singleton so the next caller rebuilds.
 */
export function _resetPowerSyncForTests() {
  _db = null;
  _connecting = null;
  _failed = false;
}

/**
 * Returns the resolved endpoint URL the client should sync against.
 * Exposed for the diagnostics page; UI shouldn't need it.
 */
export function getResolvedEndpoint() {
  return getPowerSyncUrl();
}
