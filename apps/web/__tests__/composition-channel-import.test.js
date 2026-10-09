import { describe, it, expect, vi, beforeEach } from 'vitest';
const m = vi.hoisted(() => ({
  importChannelArticle: vi.fn(), guardLegacySave: vi.fn(async () => null), saveKnowledge: vi.fn(async () => ({ result: { ok: true, status: 'saved' } })),
  consumer: vi.fn(() => ({ active: true })), legacyV2: vi.fn(() => false), saveLegacyCapture: vi.fn(),
}));
vi.mock('../app/api/lib/knowledge/channel-import.js', async (orig) => ({ ...(await orig()), importChannelArticle: m.importChannelArticle, guardLegacySave: m.guardLegacySave }));
vi.mock('../app/api/lib/services/knowledge-save.js', () => ({ saveKnowledge: m.saveKnowledge }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ legacyKnowledgeConsumerState: m.consumer }));
vi.mock('../app/api/lib/knowledge/legacy-capture-adapter.js', () => ({ legacyCanonicalIngestEnabled: m.legacyV2, saveLegacyCapture: m.saveLegacyCapture }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: vi.fn() }), getSupabase: () => ({}) }));
const { createKnowledgeService } = await import('../app/api/lib/runtime/composition.js');

const OWNER = '00000000-0000-4000-8000-00000000000a';
const payload = (o = {}) => ({ type: 'url', content: 'https://example.org/a', channel: 'telegram', ...o });
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('OWNER_USER_ID', OWNER); // P0-c: these cases are the owner's; a non-owner is canonical-only
  m.consumer.mockReturnValue({ active: true }); m.legacyV2.mockReturnValue(false);
  m.guardLegacySave.mockResolvedValue(null); m.saveKnowledge.mockResolvedValue({ result: { ok: true, status: 'saved' } });
});

describe('knowledge save routing', () => {
  it('imports eligible legacy-channel saves canonically and skips the legacy path', async () => {
    m.importChannelArticle.mockResolvedValue({ result: { ok: true, status: 'queued', id: 's1' } });
    const out = await createKnowledgeService({}).save(payload(), { userId: OWNER });
    expect(out).toEqual({ result: { ok: true, status: 'queued', id: 's1' } });
    expect(m.importChannelArticle).toHaveBeenCalledWith(payload(), expect.objectContaining({ userId: OWNER }));
    expect(m.saveKnowledge).not.toHaveBeenCalled();
  });
  it('returns import refusals without touching the legacy path', async () => {
    m.importChannelArticle.mockResolvedValue({ error: 'ITEM_REMOVED', code: 'ITEM_REMOVED', statusCode: 409 });
    expect(await createKnowledgeService({}).save(payload(), { userId: OWNER })).toMatchObject({ code: 'ITEM_REMOVED', statusCode: 409 });
    expect(m.saveKnowledge).not.toHaveBeenCalled();
  });
  it('falls back to the legacy path when the import cannot apply (no body, migration missing)', async () => {
    m.importChannelArticle.mockResolvedValue({ fallback: true });
    expect(await createKnowledgeService({}).save(payload(), { userId: OWNER })).toEqual({ result: { ok: true, status: 'saved' } });
    expect(m.saveKnowledge).toHaveBeenCalledTimes(1);
  });
  it('passes a finished bookmark extraction to the legacy path instead of fetching again', async () => {
    const extracted = { title: 'x', content: '', source_type: 'bookmark' };
    m.importChannelArticle.mockResolvedValue({ fallback: true, extracted });
    await createKnowledgeService({}).save(payload(), { userId: OWNER });
    expect(m.saveKnowledge.mock.calls[0][1].preExtracted).toBe(extracted);
  });
  it('keeps the legacy path for overwrite/ask strategies and unscoped saves', async () => {
    await createKnowledgeService({}).save(payload({ strategy: 'overwrite' }), { userId: OWNER });
    await createKnowledgeService({}).save(payload(), {});
    expect(m.importChannelArticle).not.toHaveBeenCalled();
    expect(m.saveKnowledge).toHaveBeenCalledTimes(2);
  });
  it('the canonical legacy-ingest v2 path still takes precedence when enabled', async () => {
    m.legacyV2.mockReturnValue(true); m.saveLegacyCapture.mockResolvedValue({ result: { ok: true, status: 'queued' } });
    await createKnowledgeService({}).save(payload(), { userId: OWNER });
    expect(m.saveLegacyCapture).toHaveBeenCalled(); expect(m.importChannelArticle).not.toHaveBeenCalled();
  });
  it('guards every scoped legacy save before it writes, and returns the guard answer', async () => {
    m.guardLegacySave.mockResolvedValue({ error: 'CANONICAL_OVERWRITE_UNSUPPORTED', code: 'CANONICAL_OVERWRITE_UNSUPPORTED', statusCode: 409 });
    expect(await createKnowledgeService({}).save(payload({ strategy: 'overwrite' }), { userId: OWNER })).toMatchObject({ statusCode: 409 });
    expect(m.guardLegacySave).toHaveBeenCalledWith(payload({ strategy: 'overwrite' }), expect.objectContaining({ userId: OWNER }));
    m.importChannelArticle.mockResolvedValue({ fallback: true });
    m.guardLegacySave.mockResolvedValue({ result: { ok: true, status: 'duplicate' } });
    expect(await createKnowledgeService({}).save(payload(), { userId: OWNER })).toEqual({ result: { ok: true, status: 'duplicate' } });
    expect(m.saveKnowledge).not.toHaveBeenCalled();
  });
  it('unscoped saves have no canonical items to guard', async () => {
    await createKnowledgeService({}).save(payload(), {});
    expect(m.guardLegacySave).not.toHaveBeenCalled(); expect(m.saveKnowledge).toHaveBeenCalledTimes(1);
  });
  it('maps a fenced or refused legacy write to 409 instead of an unhandled 500', async () => {
    m.saveKnowledge.mockRejectedValueOnce({ code: 'PAK01', message: 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED' });
    expect(await createKnowledgeService({}).save(payload({ strategy: 'skip' }), { userId: OWNER }))
      .toEqual({ error: 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED', code: 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED', statusCode: 409 });
    m.saveKnowledge.mockRejectedValueOnce(Object.assign(new Error('CANONICAL_OVERWRITE_UNSUPPORTED'), { code: 'CANONICAL_OVERWRITE_UNSUPPORTED' }));
    expect(await createKnowledgeService({}).save(payload({ strategy: 'overwrite' }), { userId: OWNER })).toMatchObject({ code: 'CANONICAL_OVERWRITE_UNSUPPORTED', statusCode: 409 });
    m.saveKnowledge.mockRejectedValueOnce(new Error('boom'));
    await expect(createKnowledgeService({}).save(payload({ strategy: 'skip' }), { userId: OWNER })).rejects.toThrow('boom');
  });
});
