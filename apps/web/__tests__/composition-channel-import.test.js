import { describe, it, expect, vi, beforeEach } from 'vitest';
const m = vi.hoisted(() => ({
  importChannelArticle: vi.fn(), saveKnowledge: vi.fn(async () => ({ result: { ok: true, status: 'saved' } })),
  consumer: vi.fn(() => ({ active: true })), legacyV2: vi.fn(() => false), saveLegacyCapture: vi.fn(),
}));
vi.mock('../app/api/lib/knowledge/channel-import.js', async (orig) => ({ ...(await orig()), importChannelArticle: m.importChannelArticle }));
vi.mock('../app/api/lib/services/knowledge-save.js', () => ({ saveKnowledge: m.saveKnowledge }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ legacyKnowledgeConsumerState: m.consumer }));
vi.mock('../app/api/lib/knowledge/legacy-capture-adapter.js', () => ({ legacyCanonicalIngestEnabled: m.legacyV2, saveLegacyCapture: m.saveLegacyCapture }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: vi.fn() }), getSupabase: () => ({}) }));
const { createKnowledgeService } = await import('../app/api/lib/runtime/composition.js');

const OWNER = '00000000-0000-4000-8000-00000000000a';
const payload = (o = {}) => ({ type: 'url', content: 'https://example.org/a', channel: 'telegram', ...o });
beforeEach(() => { vi.clearAllMocks(); m.consumer.mockReturnValue({ active: true }); m.legacyV2.mockReturnValue(false); });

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
});
