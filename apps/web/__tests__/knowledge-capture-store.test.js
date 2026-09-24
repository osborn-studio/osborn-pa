import { describe, it, expect, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { persistCapture } from '../app/api/lib/knowledge/capture-store.js';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';

const userId = randomUUID();
const input = (intent = 'manual') => ({ type: 'url', content: 'https://EXAMPLE.com/a?utm_source=x', channel: 'system', capture: {
  contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: 1,
  captured_at: '2026-09-13T01:00:00Z', capture_timezone: 'UTC', intent,
  supplied_body: { format: 'text', text: '原文\n"quoted"', coverage: 'full_page' },
} });
const options = { now: new Date('2026-09-13T02:00:00Z') };
const result = { ok: true, status: 'queued', capture: { receipt_id: randomUUID(), durable: true, first_manual_collection: true },
  canonical: { content_item_id: randomUUID(), canonical_id: randomUUID(), id: randomUUID() },
  materialization: { status: 'queued', sync_status: 'pending_sync', queue_state: 'waiting_for_body', pending_queue_id: randomUUID() } };
const db = (data = result, error = null) => ({ rpc: vi.fn().mockResolvedValue({ data, error }) });
const run = (overrides = {}) => persistCapture({ db: db(), userId, input: input(), provenance: { source: 'session', originKind: 'manual' }, parseOptions: options, ...overrides });

describe('dark canonical capture adapter', () => {
  it('passes authenticated user, normalized capture and explicit trusted origin to one RPC', async () => {
    const client = db(); const body = input();
    expect(await run({ db: client, input: body })).toEqual({ ...result, capture: { ...result.capture, client_event_uuid: body.capture.client_event_uuid } });
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith('knowledge_capture', {
      p_user: userId, p_capture: parseCapture(body, options), p_origin_kind: 'manual',
    });
    expect(client.rpc.mock.calls[0][1].p_capture.body_hash).toBe(createHash('sha256').update(body.capture.supplied_body.text, 'utf8').digest('hex'));
  });
  it.each([undefined, {}, { source: 'client', originKind: 'manual' }, { source: 'system', originKind: 'manual' },
    { source: 'system', originKind: 'discovery_adoption' }, { source: 'session', originKind: 'automatic' }])('rejects untrusted provenance %j before persistence', async provenance => {
    const client = db(); await expect(run({ db: client, provenance })).rejects.toMatchObject({ code: 'INVALID_PROVENANCE', status: 400 });
    expect(client.rpc).not.toHaveBeenCalled();
  });
  it('rejects a system import masquerading as manual through client intent', async () => {
    await expect(run({ provenance: { source: 'system', originKind: 'import' } })).rejects.toMatchObject({ code: 'INVALID_PROVENANCE' });
  });
  it.each([
    ['system', 'import', 'import'], ['system', 'automatic', 'import'],
    ['legacy_unknown', 'legacy_unknown', 'manual'], ['session', 'discovery_adoption', 'discovery_adoption'],
  ])('accepts explicit %s/%s without inferring from channel', async (source, originKind, intent) => {
    const client = db(); await run({ db: client, input: input(intent), provenance: { source, originKind } });
    expect(client.rpc.mock.calls[0][1].p_origin_kind).toBe(originKind);
  });
  it('does not use request-body user_id', async () => {
    const body = input(); body.user_id = randomUUID(); const client = db();
    await run({ input: body, db: client }); expect(client.rpc.mock.calls[0][1].p_user).toBe(userId);
    await expect(run({ userId: null })).rejects.toMatchObject({ status: 401 });
  });
  it('ignores client provenance and rejects session/intent mismatch', async () => {
    const body = input(); body.provenance = { source: 'session', originKind: 'manual' };
    body.capture.origin_kind = 'manual'; const client = db();
    await run({ db: client, input: body, provenance: { source: 'legacy_unknown', originKind: 'legacy_unknown' } });
    expect(client.rpc.mock.calls[0][1].p_origin_kind).toBe('legacy_unknown');
    await expect(run({ input: input('import') })).rejects.toMatchObject({ code: 'INVALID_PROVENANCE' });
  });
  it('refuses browser execution', async () => {
    vi.stubGlobal('window', {});
    try { await expect(run()).rejects.toMatchObject({ code: 'SERVER_ONLY' }); } finally { vi.unstubAllGlobals(); }
  });
  it('rejects invalid input before RPC', async () => {
    const client = db(); const body = input(); body.content = 'javascript:alert(1)';
    await expect(run({ db: client, input: body })).rejects.toMatchObject({ code: 'INVALID_CAPTURE' });
    expect(client.rpc).not.toHaveBeenCalled();
  });
  it('adds event binding to old frozen duplicates without mutating their fields', async () => {
    const duplicate = { ...result, status: 'duplicate' };
    const body = input();
    expect(await run({ db: db(duplicate), input: body })).toEqual({ ...duplicate, capture: { ...duplicate.capture, client_event_uuid: body.capture.client_event_uuid } });
    expect(duplicate.capture).not.toHaveProperty('client_event_uuid');
  });
  it.each(['IDEMPOTENCY_CONFLICT', 'CAPTURE_EPOCH_CHANGED', 'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED',
    'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED', 'LEGACY_CAPTURE_DISABLED'])('preserves safe conflict %s', async code => {
    const receipt_id = randomUUID();
    await expect(run({ db: db({ ok: false, status: 409, code, receipt_id }) })).rejects.toMatchObject({ status: 409, code, receipt_id });
  });
  it('sanitizes conflicts and thrown database failures', async () => {
    const conflict = run({ db: db({ ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT', receipt_id: result.capture.receipt_id, body: 'private' }) });
    await expect(conflict).rejects.toMatchObject({ message: 'IDEMPOTENCY_CONFLICT' });
    await expect(conflict).rejects.not.toHaveProperty('body');
    await expect(run({ db: { rpc: vi.fn().mockRejectedValue(new Error('private body')) } })).rejects.toMatchObject({ message: 'CAPTURE_PERSISTENCE_FAILED' });
  });
  it('preserves separate candidate/current IDs and actual complete extraction state', async () => {
    const complete = { ...result, status: 'duplicate',
      canonical: { ...result.canonical, revision_id: randomUUID(), candidate_revision_id: randomUUID() },
      processing: { extraction_state: 'complete', candidate_extraction_state: 'partial', scoring: 'not_requested' },
      materialization: { ...result.materialization, status: 'duplicate', sync_status: 'already_exists', queue_state: 'synced' } };
    const body = input();
    expect(await run({ db: db(complete), input: body })).toEqual({ ...complete, capture: { ...complete.capture, client_event_uuid: body.capture.client_event_uuid } });
    await expect(run({ db: db({ ...complete, materialization: { status: 'duplicate', sync_status: 'already_exists', queue_id: null, pending_queue_id: null } }) })).rejects.toMatchObject({ code: 'CAPTURE_PERSISTENCE_FAILED' });
  });
  it('never returns durable success for a failed or malformed projection', async () => {
    for (const client of [db(null, { message: 'private body', code: '23514' }), db(null), db({ ok: true }), db({ ...result, materialization: {} })]) {
      await expect(run({ db: client })).rejects.toMatchObject({ status: 500, code: 'CAPTURE_PERSISTENCE_FAILED' });
    }
  });
});
