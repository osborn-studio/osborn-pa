import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn(() => ({})), generateDigestOnSave: vi.fn() }));
vi.mock('../app/api/lib/repositories/knowledge-supabase.js', () => ({ createKnowledgeRepository: vi.fn(() => ({})) }));
vi.mock('../app/api/lib/repositories/review-supabase.js', () => ({ createReviewRepository: vi.fn() }));
vi.mock('../app/api/lib/repositories/activity-supabase.js', () => ({ createActivityRepository: vi.fn() }));
// The canonical channel import has its own tests; here it does not apply, so the legacy contract is exercised.
vi.mock('../app/api/lib/knowledge/channel-import.js', async importOriginal => ({ ...await importOriginal(), importChannelArticle: vi.fn(async () => ({ fallback: true })), guardLegacySave: vi.fn(async () => null) }));
vi.mock('../app/api/lib/services/knowledge-save.js', () => ({ saveKnowledge: vi.fn(async () => ({ result: { status: 'saved' } })) }));
vi.mock('../app/api/lib/knowledge/legacy-capture-adapter.js', async importOriginal => ({ ...await importOriginal(), saveLegacyCapture: vi.fn(async () => ({ result: { status: 'queued' } })) }));
// Keep the real consumer policy, but make this machine's marker deterministic.
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal(), lstatSync: vi.fn(() => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); }) }));
vi.mock('../app/api/lib/auth/integration-auth.js', () => ({ integrationBearerAuth: vi.fn(() => true), imaConnectorBearer: vi.fn(() => false), imaConnectorScopeError: vi.fn(() => null) }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveUserIdOrOwner: vi.fn(async () => ({ userId: '11111111-1111-4111-8111-111111111111' })),
  resolveUserId: vi.fn(async () => ({ userId: null, source: null })), PRINCIPAL_CONFLICT: 'PRINCIPAL_CONFLICT', principalConflictError: () => new Error('PRINCIPAL_CONFLICT'), buildScope: value => value }));
import { integrationBearerAuth } from '../app/api/lib/auth/integration-auth.js';
import { POST } from '../app/api/knowledge-save/route.js';
import { lstatSync } from 'node:fs';
import { createReviewRepository } from '../app/api/lib/repositories/review-supabase.js';
import { createActivityRepository } from '../app/api/lib/repositories/activity-supabase.js';
import { getServiceSupabase, generateDigestOnSave } from '../app/api/lib/knowledge/supabase.js';
import { createKnowledgeRepository } from '../app/api/lib/repositories/knowledge-supabase.js';
import { saveKnowledge } from '../app/api/lib/services/knowledge-save.js';
import { saveLegacyCapture } from '../app/api/lib/knowledge/legacy-capture-adapter.js';
import { createKnowledgeService } from '../app/api/lib/runtime/composition.js';
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const payload = { type: 'url', content: 'https://example.org/article', channel: 'telegram' };
const save = (id = owner) => createKnowledgeService({ userId: id }).save(payload);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'off');
  vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'legacy');
  vi.stubEnv('OWNER_USER_ID', owner);
});
afterEach(() => vi.unstubAllEnvs());
describe('legacy ingest/consumer consistency', () => {
  it.each(['retired', '', 'typo'])('rejects %j before database/provider/queue access', async mode => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', mode);
    const result = await save();
    expect(result).toMatchObject({ statusCode: 503, code: mode === 'retired' ? 'KNOWLEDGE_INGEST_PAUSED' : 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
    expect(getServiceSupabase).not.toHaveBeenCalled();
    expect(createKnowledgeRepository).not.toHaveBeenCalled();
    expect(saveKnowledge).not.toHaveBeenCalled();
    expect(saveLegacyCapture).not.toHaveBeenCalled();
    expect(generateDigestOnSave).not.toHaveBeenCalled();
    expect(createReviewRepository).not.toHaveBeenCalled();
    expect(createActivityRepository).not.toHaveBeenCalled();
  });
  it('also rejects unscoped callers, not only the HTTP endpoint', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    expect(await createKnowledgeService().save(payload)).toMatchObject({ statusCode: 503 });
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
  it('retains the existing save contract when the legacy consumer is active', async () => {
    expect(await save()).toEqual({ result: { status: 'saved' } });
    expect(saveKnowledge).toHaveBeenCalledOnce();
  });
  it('honors a local retirement marker', async () => {
    lstatSync.mockReturnValueOnce({});
    expect(await save()).toMatchObject({ statusCode: 503, code: 'KNOWLEDGE_INGEST_PAUSED' });
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
  it('fails closed on marker permission errors', async () => {
    lstatSync.mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    expect(await save()).toMatchObject({ statusCode: 503, code: 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
  });
  it('routes the eligible owner to canonical despite retired legacy consumer; a non-owner is canonical-only regardless (P0-c §3.3)', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner');
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    expect(await save()).toEqual({ result: { status: 'queued' } });
    expect(await save(other)).toEqual({ result: { status: 'queued' } });
    expect(saveLegacyCapture).toHaveBeenCalledTimes(2);
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
  it('a non-owner never reaches the retired legacy consumer check: canonical before the 503', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', '');
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    expect(await save(other)).toEqual({ result: { status: 'queued' } });
    expect(await save()).toMatchObject({ statusCode: 503 });
    expect(saveLegacyCapture).toHaveBeenCalledOnce();
  });
  it('never falls back after a canonical refusal', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner');
    saveLegacyCapture.mockResolvedValueOnce({ error: 'CAPTURE_UNAVAILABLE', statusCode: 503 });
    expect(await save()).toMatchObject({ statusCode: 503 });
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
});

describe('HTTP legacy save boundary with real service dispatch', () => {
  const request = () => new Request('https://pa.invalid/api/knowledge-save', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-legacy' }, body: JSON.stringify(payload),
  });
  it('returns retryable 503 instead of saved/queued, with private cache and CORS', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'KNOWLEDGE_INGEST_PAUSED', code: 'KNOWLEDGE_INGEST_PAUSED' });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(getServiceSupabase).not.toHaveBeenCalled();
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
  it('does not disclose configuration to an unauthenticated request', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    integrationBearerAuth.mockReturnValueOnce(false);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
});

describe('canonical dispatch identity and failures', () => {
  it.each(['owner', 'allowlist', 'on'])('does not grant a client to a null identity under %s', async mode => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', mode);
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired');
    expect(await createKnowledgeService().save(payload)).toMatchObject({ statusCode: 503 });
    expect(saveLegacyCapture).not.toHaveBeenCalled();
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('passes the scoped client and principal into canonical ingest', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner');
    await save();
    expect(saveLegacyCapture).toHaveBeenCalledWith(payload, { db: getServiceSupabase.mock.results[0].value, userId: owner });
  });
  it('propagates a thrown canonical failure without fallback', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', 'owner');
    saveLegacyCapture.mockRejectedValueOnce(new Error('unavailable'));
    await expect(save()).rejects.toThrow('unavailable');
    expect(saveKnowledge).not.toHaveBeenCalled();
  });
  it('preserves the unset-mode legacy default without claiming consumer liveness', async () => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', undefined);
    expect(await save()).toEqual({ result: { status: 'saved' } });
  });
});
