// __tests__/vault-reverse-flow-route.test.js
// Phase F real route — covers all branches of the behaviour matrix in
// app/api/sync/upsert-from-vault/route.js without talking to a real
// Supabase. We mock the supabase module with a tiny query-builder
// stand-in that returns canned rows + records writes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const INBOX = 'phase-f-real-bearer';
const VALID_UUID = '11111111-2222-3333-4444-555555555555';

// ── tiny Supabase stand-in ──────────────────────────────────────────────────
//
// We model just enough of the chain:
//   sb.from(table).select('*').eq('id', X).maybeSingle()    → fetch
//   sb.from(table).update(body).eq('id', X).select('*').single() → write
//
// Tests configure the next fetch + capture the next write.

const sbState = {
  fetchResult: { data: null, error: null },
  writeResult: { data: null, error: null },
  lastWrite: null,
  lastFetch: null,
};

vi.mock('../app/api/lib/knowledge/supabase.js', () => {
  function makeChain() {
    const chain = {
      _table: null,
      _isUpdate: false,
      _updateBody: null,
      _whereId: null,
      _eqs: [],
      from(table) { this._table = table; return this; },
      select() { return this; },
      eq(col, val) { if (col === 'id') this._whereId = val; this._eqs.push([col, val]); return this; },
      update(body) { this._isUpdate = true; this._updateBody = body; return this; },
      async maybeSingle() {
        sbState.lastFetch = { table: this._table, id: this._whereId, eqs: this._eqs };
        return sbState.fetchResult;
      },
      async single() {
        sbState.lastWrite = { table: this._table, id: this._whereId, body: this._updateBody, eqs: this._eqs };
        return sbState.writeResult;
      },
    };
    return chain;
  }
  return {
    getSupabase: () => ({ from: (table) => makeChain().from(table) }),
  };
});

// Helper: did a chain scope by user_id = <uuid>?
const scopedToUser = (rec, uuid) =>
  !!rec && rec.eqs.some(([c, v]) => c === 'user_id' && v === uuid);

let saved;
let routeModule;

beforeEach(async () => {
  saved = {
    INBOX_TOKEN: process.env.INBOX_TOKEN,
    FEATURE_PHASE_F_VAULT_REVERSE: process.env.FEATURE_PHASE_F_VAULT_REVERSE,
    MULTI_TENANT_READS: process.env.MULTI_TENANT_READS,
    OWNER_USER_ID: process.env.OWNER_USER_ID,
  };
  process.env.INBOX_TOKEN = INBOX;
  process.env.FEATURE_PHASE_F_VAULT_REVERSE = 'enabled';
  // Default: single-tenant (today). Individual tests opt into multi-tenant.
  delete process.env.MULTI_TENANT_READS;
  delete process.env.OWNER_USER_ID;
  sbState.fetchResult = { data: null, error: null };
  sbState.writeResult = { data: null, error: null };
  sbState.lastWrite = null;
  sbState.lastFetch = null;
  // Fresh module import each time so any module-level state resets.
  vi.resetModules();
  routeModule = await import('../app/api/sync/upsert-from-vault/route.js');
});

afterEach(() => {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function postReq(body, { bearer = INBOX } = {}) {
  const headers = new Headers();
  if (bearer) headers.set('authorization', `Bearer ${bearer}`);
  headers.set('content-type', 'application/json');
  return new Request('http://localhost/api/sync/upsert-from-vault', {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('upsert-from-vault — gating', () => {
  it('401 without bearer', async () => {
    const res = await routeModule.POST(postReq({}, { bearer: null }));
    expect(res.status).toBe(401);
  });

  it('501 when flag off', async () => {
    delete process.env.FEATURE_PHASE_F_VAULT_REVERSE;
    const res = await routeModule.POST(postReq({}));
    expect(res.status).toBe(501);
  });

  it('400 missing fields', async () => {
    const res = await routeModule.POST(postReq({ entity: 'goal' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.missing.sort()).toEqual(['changes', 'ref_id']);
  });

  it('400 invalid entity', async () => {
    const res = await routeModule.POST(postReq({
      entity: 'cats', ref_id: VALID_UUID, changes: {},
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_entity');
  });

  it('400 invalid ref_id', async () => {
    const res = await routeModule.POST(postReq({
      entity: 'goal', ref_id: 'not-a-uuid', changes: { status: 'done' },
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_ref_id');
  });

  it('200 applied:false when no whitelist fields survive filtering', async () => {
    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { title: 'rename attempt', created_at: 'forbidden' },
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toBe(false);
    expect(body.rejected.sort()).toEqual(['created_at', 'title']);
  });
});

describe('upsert-from-vault — happy path', () => {
  it('applies goal status + notes write', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'todo', done: false, archived: false, notes: 'old', updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = {
      data: { id: VALID_UUID, status: 'done', done: true, updated_at: '2026-05-11T00:00:00Z' },
      error: null,
    };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done', done: true, notes: 'shipped it' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toBe(true);
    expect(body.applied_fields.sort()).toEqual(['done', 'notes', 'status']);
    expect(sbState.lastWrite.table).toBe('goals');
    expect(sbState.lastWrite.body.status).toBe('done');
    expect(sbState.lastWrite.body.done).toBe(true);
  });

  it('maps knowledge status:archived → archived_at timestamp', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, archived_at: null, updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = {
      data: { id: VALID_UUID, archived_at: '2026-05-11T03:00:00Z' },
      error: null,
    };

    const res = await routeModule.POST(postReq({
      entity: 'knowledge',
      ref_id: VALID_UUID,
      changes: { status: 'archived' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(200);
    expect(sbState.lastWrite.table).toBe('saved_urls');
    expect(sbState.lastWrite.body.archived_at).toBeTruthy();
  });
});

describe('upsert-from-vault — 409 conflict (Q3)', () => {
  it('returns 409 when remote moved + non-notes field differs', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'archived', done: false, updated_at: '2026-05-11T00:00:00Z' },
      error: null,
    };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('conflict');
    expect(body.conflicting_fields).toContain('status');
    expect(body.remote_field_values).toEqual({ status: 'archived' });
    expect(sbState.lastWrite).toBeNull(); // never wrote
  });
});

describe('upsert-from-vault — notes 3-way merge (Q4)', () => {
  it('clean merge applies on non-overlapping additions', async () => {
    sbState.fetchResult = {
      data: {
        id: VALID_UUID,
        notes: 'shared\nremote-added',
        updated_at: '2026-05-11T00:00:00Z',
      },
      error: null,
    };
    sbState.writeResult = { data: { id: VALID_UUID, updated_at: '2026-05-11T01:00:00Z' }, error: null };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { notes: 'local-added\nshared' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
      last_seen_notes: 'shared',
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toBe(true);
    expect(body.notes_merge).toBe('clean');
    expect(sbState.lastWrite.body.notes).toContain('local-added');
    expect(sbState.lastWrite.body.notes).toContain('remote-added');
  });

  it('marker merge applies with conflict markers on overlapping edits', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, notes: 'shared\nremote-edit', updated_at: '2026-05-11T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = { data: { id: VALID_UUID, updated_at: '2026-05-11T01:00:00Z' }, error: null };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { notes: 'shared\nlocal-edit' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
      last_seen_notes: 'shared\nold',
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toBe(true);
    expect(body.notes_merge).toBe('markers');
    expect(sbState.lastWrite.body.notes).toContain('<<<<<<< remote');
    expect(sbState.lastWrite.body.notes).toContain('>>>>>>> local');
  });
});

describe('upsert-from-vault — 404 + Supabase errors', () => {
  it('404 when row not found', async () => {
    sbState.fetchResult = { data: null, error: null };
    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
    }));
    expect(res.status).toBe(404);
  });

  it('500 on supabase fetch error', async () => {
    sbState.fetchResult = { data: null, error: { message: 'boom' } };
    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('supabase_fetch_failed');
  });

  it('500 on supabase write error', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'todo', updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = { data: null, error: { message: 'write boom' } };
    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('supabase_write_failed');
  });
});

describe('upsert-from-vault — updated_at bump', () => {
  it('stamps updated_at on the write but keeps applied_fields semantic', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'todo', done: false, updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = { data: { id: VALID_UUID, updated_at: '2026-05-11T00:00:00Z' }, error: null };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    // the housekeeping bump is written...
    expect(sbState.lastWrite.body.updated_at).toBeTruthy();
    expect(typeof sbState.lastWrite.body.updated_at).toBe('string');
    // ...but is NOT reported as a user-meaningful applied field
    expect(body.applied_fields).not.toContain('updated_at');
    expect(body.applied_fields).toContain('status');
  });
});

describe('upsert-from-vault — owner scoping (multi-tenant)', () => {
  const OWNER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  it('single-tenant (default): does NOT scope by user_id', async () => {
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'todo', updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = { data: { id: VALID_UUID }, error: null };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(200);
    expect(sbState.lastFetch.eqs.every(([c]) => c !== 'user_id')).toBe(true);
    expect(sbState.lastWrite.eqs.every(([c]) => c !== 'user_id')).toBe(true);
  });

  it('MULTI_TENANT_READS=on: scopes BOTH read and write by owner user_id', async () => {
    process.env.MULTI_TENANT_READS = 'on';
    process.env.OWNER_USER_ID = OWNER;
    sbState.fetchResult = {
      data: { id: VALID_UUID, status: 'todo', updated_at: '2026-05-10T00:00:00Z' },
      error: null,
    };
    sbState.writeResult = { data: { id: VALID_UUID }, error: null };

    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(200);
    expect(scopedToUser(sbState.lastFetch, OWNER)).toBe(true);
    expect(scopedToUser(sbState.lastWrite, OWNER)).toBe(true);
  });

  it('MULTI_TENANT_READS=on but no owner resolvable → 403, never touches the DB', async () => {
    process.env.MULTI_TENANT_READS = 'on';
    // OWNER_USER_ID intentionally unset → resolveUserIdOrOwner yields null
    const res = await routeModule.POST(postReq({
      entity: 'goal',
      ref_id: VALID_UUID,
      changes: { status: 'done' },
      last_seen_updated_at: '2026-05-10T00:00:00Z',
    }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden');
    expect(sbState.lastFetch).toBeNull();
    expect(sbState.lastWrite).toBeNull();
  });
});
