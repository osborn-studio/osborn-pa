// W11: the additive `receipt` object on POST /api/knowledge-save.
// Real route + real composition + real producers; only the Supabase client, fetch and the LLM
// transport are faked. Fixtures use five distinct ids and column projections that match
// knowledge/supabase.js (recordSavedUrl / checkDuplicate / findByExternalIdentity) and
// repositories/knowledge-supabase.js (replaceOwned).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { readFileSync } from 'node:fs';

vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
vi.mock('../app/api/lib/auth/principal-observation.js', () => ({ observePrincipal: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', async (orig) => ({ ...(await orig()), getServiceSupabase: vi.fn(), getSupabase: vi.fn() }));
// The retirement marker lives in the developer's home directory; the host filesystem is a boundary here.
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ legacyKnowledgeConsumerState: () => ({ active: true, code: 'LEGACY_KNOWLEDGE_ACTIVE' }) }));
vi.mock('../app/api/lib/llm.js', async (orig) => ({ ...(await orig()), callLLM: async () => ({ ok: false, error: 'LLM_OFF' }) }));

import { getServerSupabase } from '../lib/supabase/server.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';
import { normalizeCaptureUrl } from '../app/api/lib/knowledge/capture-contract.js';
import { importChannelArticle } from '../app/api/lib/knowledge/channel-import.js';
import { importImaArticle } from '../app/api/lib/knowledge/ima-import.js';
import { saveKnowledge } from '../app/api/lib/services/knowledge-save.js';
import { attachReceipt, RECEIPT_META, resolveReceiptOrigin, tagResult } from '../app/api/lib/knowledge/save-receipt.js';
import * as route from '../app/api/knowledge-save/route.js';

const schema = JSON.parse(readFileSync(new URL('../app/api/lib/knowledge/save-receipt.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv({ strict: false }).compile(schema);

const OWNER = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const APP = 'https://app.pa.test';
const NOW = '2026-10-23T08:00:00.000Z';
// Five distinct identifiers: saved row, canonical identity, content item, revision, source version.
const ID = {
  saved: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', canon: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  item: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', rev: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  ver: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
};
const MEDIA = 'wechatarticle_de82146f39362de666cd25168adaa6d0_001d1f2fbef6fc4048efd3790d21e0b3';

// ── in-memory Supabase fake honouring select() projections ──────────────────────────────
function makeDb(handlers = {}) {
  const tables = {};
  const rowsOf = (t) => (tables[t] ??= []);
  const project = (row, cols) => {
    if (!cols || cols === '*') return { ...row };
    const out = {};
    for (const c of cols.split(',').map((s) => s.trim())) if (c in row) out[c] = row[c];
    return out;
  };
  class Q {
    constructor(table) { this.t = table; this.op = 'select'; this.filters = []; this.cols = null; this.payload = null; this.mode = 'many'; }
    select(cols = '*') { this.cols = cols; return this; }
    insert(p) { this.op = 'insert'; this.payload = p; return this; }
    upsert(p, o) { this.op = 'upsert'; this.payload = p; this.onConflict = o?.onConflict; return this; }
    update(p) { this.op = 'update'; this.payload = p; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    not(c, op, v) { if (op === 'is' && v === null) this.filters.push((r) => r[c] != null); return this; }
    is(c, v) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
    limit() { return this; }
    order() { return this; }
    maybeSingle() { this.mode = 'maybe'; return this.run(); }
    single() { this.mode = 'single'; return this.run(); }
    then(res, rej) { return this.run().then(res, rej); }
    async run() {
      const all = rowsOf(this.t);
      const match = (r) => this.filters.every((f) => f(r));
      let hit;
      if (this.op === 'insert') {
        const row = { id: randomUUID(), created_at: NOW, ...this.payload };
        all.push(row); hit = [row];
      } else if (this.op === 'upsert') {
        const keys = (this.onConflict || '').split(',').filter(Boolean);
        let row = all.find((r) => keys.length && keys.every((k) => r[k] === this.payload[k]));
        if (row) Object.assign(row, this.payload); else { row = { id: randomUUID(), created_at: NOW, ...this.payload }; all.push(row); }
        hit = [row];
      } else if (this.op === 'update') {
        hit = all.filter(match); hit.forEach((r) => Object.assign(r, this.payload));
      } else if (this.op === 'delete') {
        hit = all.filter(match); tables[this.t] = all.filter((r) => !match(r));
      } else hit = all.filter(match);
      const out = this.cols ? hit.map((r) => project(r, this.cols)) : hit;
      if (this.mode === 'maybe') return { data: out[0] ?? null, error: null };
      if (this.mode === 'single') return out[0] ? { data: out[0], error: null } : { data: null, error: { message: 'no rows' } };
      return { data: this.cols || this.op === 'select' ? out : null, error: null };
    }
  }
  const db = {
    tables, rowsOf,
    from: (t) => new Q(t),
    rpc: vi.fn(async (name, args) => {
      const h = db.handlers[name];
      return h ? h(args) : { data: null, error: { message: `unhandled rpc ${name}` } };
    }),
    handlers,
  };
  return db;
}

// ── harness ─────────────────────────────────────────────────────────────────────────────
let db; let vaultOk; let fetched;
const ENV = { NODE_ENV: 'test', OWNER_USER_ID: OWNER, INTEGRATION_TOKEN: 'synthetic-private', INBOX_TOKEN: 'synthetic-public',
  NEXT_PUBLIC_INBOX_TOKEN: 'synthetic-public', KNOWLEDGE_CAPTURE_V2: '', KNOWLEDGE_CAPTURE_ALLOWLIST: '', KNOWLEDGE_LEGACY_INGEST_V2: '',
  MULTI_TENANT_READS: '', PA_BRIDGE_ENABLED: '', IMA_CONNECTOR_TOKEN: '', BRAIN_AUTO_ANALYSIS: '', OBSIDIAN_WRITE_URL: 'http://vault.test',
  OWNER_INTEGRATION_TOKEN: '', APP_URL: APP };
const post = async (body, headers = {}, bearer = 'synthetic-private') => {
  const res = await route.POST(new Request('https://request-host.invalid/api/knowledge-save', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
};
const strip = (json) => { const { receipt, ...rest } = json; return rest; };
const distinct = (...values) => expect(new Set(values).size).toBe(values.length);
const receiptOf = (out) => { expect(out.status).toBe(200); expect(validate(out.json.receipt), JSON.stringify(validate.errors)).toBe(true); return out.json.receipt; };

beforeEach(() => {
  vi.clearAllMocks(); __resetFeatureCache();
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  db = makeDb(); vaultOk = true; fetched = [];
  getServiceSupabase.mockImplementation(() => db);
  getServerSupabase.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: null } }) } });
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    fetched.push(String(url));
    if (String(url).startsWith('http://vault.test')) return { ok: vaultOk, status: vaultOk ? 200 : 503, body: null };
    return { ok: false, status: 404, body: null, text: async () => '' };
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// ── A: legacy save ──────────────────────────────────────────────────────────────────────
describe('path A legacy_save (real saveKnowledge through composition)', () => {
  const urlBody = (o = {}) => ({ type: 'url', content: 'https://example.com/a', channel: 'telegram', external: { id: 'req-ext-1' }, ...o });

  it('saved: row-derived fields, request copies stay null, five ids stay separate', async () => {
    const out = await post(urlBody());
    const r = receiptOf(out);
    const row = db.rowsOf('saved_urls')[0];
    expect(out.json.status).toBe('saved');
    expect(r).toMatchObject({ version: 1, path: 'legacy_save', status: 'saved', saved_id: row.id, materialization_state: 'materialized',
      revision_id: null, source_version_id: null, duplicate: null, source_url: 'https://example.com/a', external_id: null });
    expect(r.content_item_id).toBe(out.json.canonical.content_item_id);
    expect(r.canonical_id).toBe(out.json.canonical.canonical_id);
    expect(r.canonical_path).toBe(out.json.obsidian_path);
    expect(r.saved_at).toBe(NOW);
    distinct(r.saved_id, r.canonical_id, r.content_item_id);
    expect(r.links).toEqual({ reader: `${APP}/knowledge?open=${row.id}`, reader_item: null });
    expect(r.provenance).not.toHaveProperty('external_id');
    expect(Object.values(r.provenance).every((v) => ['rpc', 'row', 'derived'].includes(v))).toBe(true);
    // the request's external id is still echoed by the unchanged legacy key, never by the receipt
    expect(out.json.canonical.external_id).toBe('req-ext-1');
  });

  it('queued when the direct vault write fails', async () => {
    vaultOk = false;
    const out = await post(urlBody({ external: undefined }));
    const r = receiptOf(out);
    expect(out.json.status).toBe('queued');
    expect(r).toMatchObject({ status: 'queued', materialization_state: 'pending', external_id: null });
  });

  it('bridge on: source_version_id comes from the bridge record, ids stay distinct', async () => {
    vi.stubEnv('PA_BRIDGE_ENABLED', 'on');
    db.handlers.pa_bridge_ready = async () => ({ data: { version: '1.0', ready: true, canonical_reader: true }, error: null });
    db.handlers.pa_bridge_capture = async () => ({ data: { contentItemId: ID.item, canonicalId: ID.canon, assetId: ID.rev, versionId: ID.ver, bridgeState: 'ready' }, error: null });
    const out = await post(urlBody());
    const r = receiptOf(out);
    expect(r).toMatchObject({ canonical_id: ID.canon, content_item_id: ID.item, source_version_id: ID.ver, revision_id: null });
    expect(out.json.canonical.version_id).toBe(ID.ver);
    distinct(r.saved_id, r.canonical_id, r.content_item_id, r.source_version_id);
  });

  it('text save (overwrite strategy keeps the legacy path): no source_url, no external_id', async () => {
    const out = await post({ type: 'text', content: 'a plain note body', channel: 'telegram', strategy: 'overwrite', external: { id: 'req-ext-2' } });
    const r = receiptOf(out);
    expect(r).toMatchObject({ path: 'legacy_save', status: 'saved', source_url: null, external_id: null });
    expect(r.provenance).not.toHaveProperty('source_url');
    expect(r.provenance).not.toHaveProperty('external_id');
  });

  it('overwrite of an existing row: replaceOwned projection has no external_id', async () => {
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: 'https://example.com/a', title: 'old', tags: [], obsidian_path: '00-inbox/old.md',
      created_at: '2026-01-01T00:00:00.000Z', channel: 'telegram', source_type: 'bookmark', external_id: 'row-ext' });
    const out = await post(urlBody({ strategy: 'overwrite' }));
    const r = receiptOf(out);
    expect(out.json.status).toBe('saved');
    expect(r).toMatchObject({ saved_id: ID.saved, external_id: null, saved_at: '2026-01-01T00:00:00.000Z', source_url: 'https://example.com/a' });
  });

  it('duplicate (auto): checkDuplicate projection; external_id null, row url and time', async () => {
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: 'https://example.com/a', title: 'T', tags: ['x'], obsidian_path: '05-knowledge/t.md',
      created_at: '2026-02-02T00:00:00.000Z', channel: 'telegram', external_id: 'row-ext' });
    const out = await post(urlBody());
    const r = receiptOf(out);
    expect(out.json.status).toBe('duplicate');
    expect(r).toMatchObject({ status: 'duplicate', saved_id: ID.saved, materialization_state: 'already_exists', revision_id: null, source_version_id: null,
      source_url: 'https://example.com/a', canonical_path: '05-knowledge/t.md', saved_at: '2026-02-02T00:00:00.000Z', external_id: null,
      duplicate: { behavior: 'reuse_existing', existing_saved_id: ID.saved, reason: null } });
    expect(r.provenance).not.toHaveProperty('external_id');
  });

  it('duplicate by external identity: row external_id counts, a row without url never falls back to the request text', async () => {
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: '', title: 'N', tags: [], obsidian_path: '00-inbox/n.md',
      created_at: '2026-03-03T00:00:00.000Z', channel: 'telegram', external_id: 'row-ext' });
    const out = await post({ type: 'text', content: 'request text that must not leak', channel: 'telegram', strategy: 'skip', external: { id: 'row-ext' } });
    const r = receiptOf(out);
    expect(out.json.canonical.source_url).toBe('request text that must not leak'); // legacy key unchanged
    expect(r.source_url).toBeNull();
    expect(r.provenance).not.toHaveProperty('source_url');
    expect(r).toMatchObject({ path: 'legacy_save', external_id: 'row-ext', saved_id: ID.saved, materialization_state: 'already_exists' });
    expect(r.provenance.external_id).toBe('row');
    expect(JSON.stringify(r)).not.toContain('request text that must not leak');
  });

  it.each([['skip', 'duplicate_skipped', 'skipped'], ['ask', 'duplicate_needs_decision', 'needs_decision']])('strategy %s on a known url', async (strategy, status, behavior) => {
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: 'https://example.com/a', title: 'T', tags: [], obsidian_path: '05-knowledge/t.md',
      created_at: '2026-02-02T00:00:00.000Z', channel: 'telegram' });
    const out = await post(urlBody({ strategy }));
    const r = receiptOf(out);
    expect(out.json.status).toBe(status);
    expect(r).toMatchObject({ status, saved_id: ID.saved, materialization_state: 'already_exists', external_id: null, source_url: 'https://example.com/a',
      duplicate: { behavior, existing_saved_id: ID.saved, reason: null } });
  });

  it('canonical-only (ownerSideEffects off) is tagged and receipted by the same producer', async () => {
    const repo = { getByExternalIdentity: async () => null, getByUrl: async () => null,
      create: async () => ({ id: ID.saved, url: null, created_at: NOW, obsidian_path: 'x/y.md' }), enqueue: vi.fn() };
    const { result } = await saveKnowledge({ type: 'text', content: 'body of a non-owner note', channel: 'telegram', external: { id: 'x1' } },
      { repo, userId: USER_B, ownerSideEffects: false });
    expect(result[RECEIPT_META]).toMatchObject({ producer: 'legacy_save' });
    const r = attachReceipt(result, { origin: APP }).receipt;
    expect(validate(r)).toBe(true);
    expect(r).toMatchObject({ materialization_state: 'canonical_only', status: 'saved', saved_id: ID.saved, external_id: null, source_url: null });
    expect(repo.enqueue).not.toHaveBeenCalled();
  });
});

// ── B: channel import ───────────────────────────────────────────────────────────────────
describe('path B channel_import', () => {
  const body = (o = {}) => ({ type: 'url', content: 'https://example.com/b', channel: 'telegram',
    extracted: { title: 'Req title', content: 'A body long enough for the import.' }, external: { id: 'req-ext-b' }, ...o });
  const queued = { ok: true, status: 'queued', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon, revision_id: ID.rev, canonical_path: 'kb/b.md' };

  it('queued: RPC ids only; request-copied source_url/external_id are null', async () => {
    db.handlers.knowledge_channel_import = async () => ({ data: { ...queued, saved_at: NOW }, error: null });
    const out = await post(body());
    const r = receiptOf(out);
    expect(r.saved_at).toBe(NOW);
    expect(r.provenance.saved_at).toBe('rpc');
    expect(out.json.canonical.source_url).toBe('https://example.com/b'); // unchanged legacy copy
    expect(out.json.canonical.external_id).toBe('req-ext-b');
    expect(r).toMatchObject({ path: 'channel_import', status: 'queued', saved_id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item,
      revision_id: ID.rev, source_version_id: null, source_url: null, external_id: null, canonical_path: 'kb/b.md', saved_at: NOW,
      materialization_state: 'pending', duplicate: null });
    distinct(r.saved_id, r.canonical_id, r.content_item_id, r.revision_id);
    expect(out.json.materialization_state).toBe('pending');
    expect(r.provenance).not.toHaveProperty('source_url');
    expect(r.provenance).not.toHaveProperty('external_id');
    expect(r.links.reader).toBe(`${APP}/knowledge?open=${ID.saved}`);
  });

  const dup = { ok: true, status: 'duplicate', reason: 'url', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon, canonical_path: 'kb/b.md', imported: true };
  it('duplicate with a readable row: row values, old pending+already_exists pair preserved on the legacy keys', async () => {
    db.handlers.knowledge_channel_import = async () => ({ data: dup, error: null });
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: 'https://example.com/b', title: 'Row', tags: [], obsidian_path: null,
      created_at: '2026-04-04T00:00:00.000Z', external_id: 'row-ext-b', corpus_state: 'pending', action_state: 'pending' });
    const out = await post(body());
    const r = receiptOf(out);
    expect(out.json.materialization).toMatchObject({ sync_status: 'already_exists' });
    expect(out.json.materialization_state).toBe('pending');
    expect(r).toMatchObject({ status: 'duplicate', saved_id: ID.saved, content_item_id: ID.item, canonical_id: ID.canon, revision_id: null,
      source_url: 'https://example.com/b', external_id: 'row-ext-b', saved_at: '2026-04-04T00:00:00.000Z', materialization_state: 'already_exists',
      duplicate: { behavior: 'reuse_existing', existing_saved_id: ID.saved, reason: 'url' } });
    expect(r.provenance).toMatchObject({ source_url: 'row', external_id: 'row', saved_id: 'rpc' });
  });

  it('duplicate whose row read fails: the request fallbacks never reach the receipt', async () => {
    db.handlers.knowledge_channel_import = async () => ({ data: dup, error: null });
    // no saved_urls row -> finish() reads null and legacyResult falls back to the request values
    const out = await post(body());
    const r = receiptOf(out);
    expect(out.json.canonical.source_url).toBe('https://example.com/b');
    expect(out.json.canonical.external_id).toBe('req-ext-b');
    expect(r).toMatchObject({ source_url: null, external_id: null, saved_id: ID.saved, materialization_state: 'already_exists' });
    expect(r.provenance).not.toHaveProperty('source_url');
    expect(r.provenance).not.toHaveProperty('external_id');
    expect(JSON.stringify(r)).not.toContain('req-ext-b');
  });

  it('guard answer (ask on a known canonical item) is tagged by the same producer', async () => {
    const urlNorm = normalizeCaptureUrl('https://example.com/b');
    db.rowsOf('content_item').push({ id: ID.item, user_id: OWNER, url_norm: urlNorm, canonical_id: ID.canon, canonical_path: 'kb/b.md',
      saved_url_id: ID.saved, current_revision_id: ID.rev, removed_at: null });
    db.rowsOf('saved_urls').push({ id: ID.saved, user_id: OWNER, url: 'https://example.com/b', title: 'Row', tags: [], obsidian_path: null,
      created_at: '2026-04-04T00:00:00.000Z', external_id: null });
    const out = await post(body({ strategy: 'ask', extracted: undefined }));
    const r = receiptOf(out);
    expect(out.json.status).toBe('duplicate_needs_decision');
    expect(r).toMatchObject({ path: 'channel_import', status: 'duplicate_needs_decision', saved_id: ID.saved, content_item_id: ID.item, canonical_id: ID.canon,
      materialization_state: 'already_exists', duplicate: { behavior: 'needs_decision', existing_saved_id: ID.saved } });
  });
});

// ── C: IMA ──────────────────────────────────────────────────────────────────────────────
describe('path C ima_import', () => {
  const ima = (o = {}) => ({ type: 'url', content: 'https://mp.weixin.qq.com/s/x', channel: 'ima',
    extracted: { title: 'T', content: 'A long enough markdown body.' }, external: { id: MEDIA, source_name: 'IMA' }, ...o });
  const queued = { ok: true, status: 'queued', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon, revision_id: ID.rev };

  describe('environment connector token (general exit)', () => {
    beforeEach(() => { vi.stubEnv('IMA_CONNECTOR_TOKEN', 'ima-connector-secret'); });
    it('queued: canonical.id is the dedupe identity, not the saved row', async () => {
      db.handlers.knowledge_ima_import = async () => ({ data: queued, error: null });
      const out = await post(ima(), {}, 'ima-connector-secret');
      const r = receiptOf(out);
      expect(out.json.canonical).toEqual({ id: ID.canon, item_id: ID.item, revision_id: ID.rev }); // legacy shape intact
      expect(r).toMatchObject({ path: 'ima_import', status: 'queued', saved_id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item, revision_id: ID.rev,
        source_version_id: null, source_url: null, canonical_path: null, saved_at: null, external_id: null, materialization_state: 'pending', duplicate: null });
      distinct(r.saved_id, r.canonical_id, r.content_item_id, r.revision_id);
      expect(out.json.external_id).toBe(MEDIA);
      expect(JSON.stringify(r)).not.toContain(MEDIA);
    });
    it('duplicate reusing a row of another external identity: external_id stays null', async () => {
      db.handlers.knowledge_ima_import = async () => ({ data: { ok: true, status: 'duplicate', reason: 'url', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon }, error: null });
      const out = await post(ima(), {}, 'ima-connector-secret');
      const r = receiptOf(out);
      expect(out.json.external_id).toBe(MEDIA);
      expect(r).toMatchObject({ status: 'duplicate', saved_id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item, revision_id: null, external_id: null,
        materialization_state: 'already_exists', duplicate: { behavior: 'reuse_existing', existing_saved_id: ID.saved, reason: 'url' } });
    });
  });

  describe('personal ima_connector token (first exit)', () => {
    const tok = 'b'.repeat(43);
    beforeEach(() => {
      db.handlers.resolve_api_token = async (p) => ({ data: p.p_hash === hashToken(tok) ? { ok: true, id: '33333333-3333-4333-8333-333333333333', user_id: USER_B, kind: 'ima_connector' } : { ok: false, code: 'NOT_FOUND' }, error: null });
      db.handlers.has_feature = async () => ({ data: true, error: null });
    });
    it('queued and duplicate both carry a receipt', async () => {
      db.handlers.knowledge_ima_import = async () => ({ data: queued, error: null });
      const q = receiptOf(await post(ima(), {}, tok));
      expect(q).toMatchObject({ path: 'ima_import', status: 'queued', saved_id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item, revision_id: ID.rev });
      db.handlers.knowledge_ima_import = async () => ({ data: { ok: true, status: 'duplicate', reason: 'external_id', saved_id: ID.saved }, error: null });
      const d = receiptOf(await post(ima(), {}, tok));
      expect(d).toMatchObject({ status: 'duplicate', saved_id: ID.saved, canonical_id: null, content_item_id: null, materialization_state: 'already_exists',
        duplicate: { behavior: 'reuse_existing', existing_saved_id: ID.saved, reason: 'external_id' } });
    });
  });
});

// ── D: legacy capture RPC ───────────────────────────────────────────────────────────────
describe('path D legacy_capture', () => {
  const d = (o = {}) => ({ ok: true, status: 'queued', title: 'T', tags: [], canonical: { id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item,
    source_url: 'https://example.com/d', canonical_path: 'kb/d.md', saved_at: NOW, external_id: 'rpc-ext', obsidian_path: 'kb/d.md' },
    materialization: { status: 'queued', sync_status: 'pending_sync' }, duplicate: null, reader_link: `/knowledge/reader?item=${ID.item}`, ...o });
  beforeEach(() => { vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner'); });
  const body = (o = {}) => ({ type: 'url', content: 'https://example.com/d', channel: 'telegram', extracted: { title: 'T', content: 'short body' }, ...o });

  it('queued: RPC fields, reader_item link, no revision/version', async () => {
    db.handlers.knowledge_capture_legacy = async () => ({ data: d(), error: null });
    const out = await post(body());
    const r = receiptOf(out);
    expect(r).toMatchObject({ path: 'legacy_capture', status: 'queued', saved_id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item, revision_id: null,
      source_version_id: null, source_url: 'https://example.com/d', canonical_path: 'kb/d.md', saved_at: NOW, external_id: 'rpc-ext',
      materialization_state: 'unknown', duplicate: null });
    expect(r.links).toEqual({ reader: `${APP}/knowledge?open=${ID.saved}`, reader_item: `${APP}/knowledge/reader?item=${ID.item}` });
    expect(out.json.reader_link).toBe(`/knowledge/reader?item=${ID.item}`);
    distinct(r.saved_id, r.canonical_id, r.content_item_id);
  });
  it('duplicate maps the RPC duplicate object', async () => {
    db.handlers.knowledge_capture_legacy = async () => ({ data: d({ status: 'duplicate_needs_decision', duplicate: { behavior: 'needs_decision', existing_id: ID.saved } }), error: null });
    const r = receiptOf(await post(body({ strategy: 'ask' })));
    expect(r).toMatchObject({ status: 'duplicate_needs_decision', duplicate: { behavior: 'needs_decision', existing_saved_id: ID.saved, reason: null } });
  });
});

// ── contract-wide ───────────────────────────────────────────────────────────────────────
describe('receipt contract', () => {
  const setup = () => { db.handlers.knowledge_channel_import = async () => ({ data: { ok: true, status: 'queued', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon, revision_id: ID.rev }, error: null }); };
  const body = { type: 'text', content: 'a note with a body', channel: 'telegram' };

  it('only adds one top-level key: the rest of the response is unchanged and no meta leaks into JSON', async () => {
    setup();
    const out = await post(body);
    expect(Object.keys(out.json).filter((k) => k === 'receipt')).toEqual(['receipt']);
    const raw = JSON.stringify(out.json);
    expect(raw).not.toContain('pa.receipt-meta');
    const bare = strip(out.json);
    expect(bare).toMatchObject({ ok: true, status: 'queued', id: ID.saved, materialization_state: 'pending' });
    expect(Object.keys(out.json.receipt).sort()).toEqual(['canonical_id', 'canonical_path', 'content_item_id', 'duplicate', 'external_id', 'links', 'materialization_state',
      'path', 'provenance', 'revision_id', 'saved_at', 'saved_id', 'source_url', 'source_version_id', 'status', 'version']);
  });

  it('removing receipt leaves exactly what the producer returned (B, C, D)', async () => {
    const rpcData = { ok: true, status: 'queued', saved_id: ID.saved, item_id: ID.item, canonical_id: ID.canon, revision_id: ID.rev };
    db.handlers.knowledge_channel_import = async () => ({ data: rpcData, error: null });
    const payload = { type: 'text', content: 'a note with a body', channel: 'telegram' };
    const bare = await importChannelArticle(payload, { db, userId: OWNER });
    expect(strip((await post(payload)).json)).toEqual(JSON.parse(JSON.stringify(bare.result)));

    db.handlers.knowledge_ima_import = async () => ({ data: rpcData, error: null });
    vi.stubEnv('IMA_CONNECTOR_TOKEN', 'ima-connector-secret');
    const imaPayload = { type: 'url', content: 'https://mp.weixin.qq.com/s/x', channel: 'ima', extracted: { title: 'T', content: 'A long enough markdown body.' }, external: { id: MEDIA } };
    const imaBare = await importImaArticle({ ...imaPayload, extracted: imaPayload.extracted }, { db, userId: OWNER });
    expect(strip((await post(imaPayload, {}, 'ima-connector-secret')).json)).toEqual(JSON.parse(JSON.stringify(imaBare.result)));

    vi.unstubAllEnvs(); for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner');
    const dData = { ok: true, status: 'queued', title: 'T', canonical: { id: ID.saved, canonical_id: ID.canon, content_item_id: ID.item }, duplicate: null };
    db.handlers.knowledge_capture_legacy = async () => ({ data: dData, error: null });
    expect(strip((await post({ type: 'url', content: 'https://example.com/d', channel: 'telegram', extracted: { title: 'T', content: 'short body' } })).json)).toEqual(dData);
  });

  it('error responses and protocol v2 carry no receipt', async () => {
    setup();
    for (const out of [await post('{bad json'), await post(body, {}, 'wrong-token'), await post({ type: 'nope', content: 'x' })]) {
      expect(out.status).toBeGreaterThanOrEqual(400); expect(out.json).not.toHaveProperty('receipt');
    }
    vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'owner');
    db.handlers.knowledge_capture = async () => ({ data: { ok: true, status: 'queued', capture: { receipt_id: randomUUID(), durable: true },
      canonical: { content_item_id: ID.item, canonical_id: ID.canon, id: ID.saved },
      processing: { extraction_state: 'partial', scoring: 'not_requested' },
      materialization: { pending_queue_id: randomUUID(), sync_status: 'pending_sync', queue_state: 'waiting_for_body' } }, error: null });
    const v2 = await post({ type: 'url', content: 'https://example.com/v2', channel: 'manual', capture: { contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: 1,
      captured_at: '2026-09-13T01:00:00Z', intent: 'manual', supplied_body: { format: 'text', text: 'Unverified original', coverage: 'full_page' } } },
    { 'X-PA-Capture-Protocol': 'capture-v2', 'X-PA-Expected-Principal': OWNER });
    expect(v2.status).toBe(200); expect(v2.json).not.toHaveProperty('receipt');
  });

  it('an untagged success is returned untouched with a warning, never an error', () => {
    const result = { ok: true, status: 'saved' };
    expect(attachReceipt(result, { origin: APP })).toBe(result);
    expect(console.warn).toHaveBeenCalledWith('[knowledge-save] receipt_meta_missing');
    const tagged = tagResult({ ok: true }, 'ima_import');
    expect(Object.keys(tagged)).toEqual(['ok']);
    expect(Object.getOwnPropertyDescriptor(tagged, RECEIPT_META).enumerable).toBe(false);
  });

  describe('links use only the configured APP_URL', () => {
    it.each([['unset', undefined], ['blank', ''], ['garbage', 'not a url'], ['ftp', 'ftp://files.example'], ['file', 'file:///etc/passwd'], ['javascript', 'javascript:alert(1)']])(
      'APP_URL %s -> null links', async (_n, value) => {
        setup();
        if (value === undefined) delete process.env.APP_URL; else vi.stubEnv('APP_URL', value);
        const r = receiptOf(await post(body));
        expect(r.links).toEqual({ reader: null, reader_item: null });
        expect(resolveReceiptOrigin()).toBeNull();
      });
    it('normalizes a valid origin and ignores NEXT_PUBLIC_APP_ORIGIN and hostile request headers', async () => {
      setup();
      vi.stubEnv('APP_URL', 'http://localhost:3000/some/path?x=1');
      vi.stubEnv('NEXT_PUBLIC_APP_ORIGIN', 'https://other.example');
      const r = receiptOf(await post(body, { Origin: 'https://evil.example', Host: 'evil.example', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http' }));
      expect(r.links.reader).toBe(`http://localhost:3000/knowledge?open=${ID.saved}`);
    });
    it('NEXT_PUBLIC_APP_ORIGIN alone does nothing', async () => {
      setup(); delete process.env.APP_URL; vi.stubEnv('NEXT_PUBLIC_APP_ORIGIN', 'https://other.example');
      expect(receiptOf(await post(body)).links.reader).toBeNull();
    });
  });

  describe('schema validation (negative cases)', () => {
    let good;
    beforeEach(async () => { setup(); good = receiptOf(await post(body)); });
    const clone = () => JSON.parse(JSON.stringify(good));
    it('rejects a bad enum, an extra key at any level, a wrong type, a missing key and a request provenance', () => {
      const cases = [
        (r) => { r.materialization_state = 'done'; },
        (r) => { r.path = 'v2'; },
        (r) => { r.extra = 1; },
        (r) => { r.links.extra = 'x'; },
        (r) => { r.duplicate = { behavior: 'x', existing_saved_id: null, reason: null, extra: 1 }; },
        (r) => { r.saved_id = 5; },
        (r) => { r.version = 2; },
        (r) => { delete r.revision_id; },
        (r) => { r.provenance.saved_id = 'request'; },
        (r) => { r.provenance.nope = 'rpc'; },
      ];
      for (const mutate of cases) { const r = clone(); mutate(r); expect(validate(r)).toBe(false); }
      expect(validate(clone())).toBe(true);
    });
  });
});
