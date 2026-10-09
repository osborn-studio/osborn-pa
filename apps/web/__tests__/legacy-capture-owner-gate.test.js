// __tests__/legacy-capture-owner-gate.test.js — second-user design §3.3 / P0-c:
// a non-owner capture goes canonical-only; the direct vault write, articles_queue enqueue and
// synchronous classification/title LLM run only for the owner. The owner's path is unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  importChannelArticle: vi.fn(), guardLegacySave: vi.fn(async () => null),
  saveKnowledge: vi.fn(async () => ({ result: { ok: true, status: 'saved' } })),
  consumer: vi.fn(() => ({ active: true })), legacyV2: vi.fn(() => false), saveLegacyCapture: vi.fn(),
}));
vi.mock('../app/api/lib/knowledge/channel-import.js', async (orig) => ({ ...(await orig()), importChannelArticle: m.importChannelArticle, guardLegacySave: m.guardLegacySave }));
vi.mock('../app/api/lib/services/knowledge-save.js', () => ({ saveKnowledge: m.saveKnowledge }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ legacyKnowledgeConsumerState: m.consumer }));
vi.mock('../app/api/lib/knowledge/legacy-capture-adapter.js', () => ({ legacyCanonicalIngestEnabled: m.legacyV2, saveLegacyCapture: m.saveLegacyCapture }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: vi.fn() }), getSupabase: () => ({}) }));
const { createKnowledgeService } = await import('../app/api/lib/runtime/composition.js');

const OWNER = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const payload = (o = {}) => ({ type: 'url', content: 'https://example.org/a', channel: 'telegram', ...o });

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('KNOWLEDGE_LEGACY_INGEST_V2', '');
  m.consumer.mockReturnValue({ active: true }); m.legacyV2.mockReturnValue(false);
  m.guardLegacySave.mockResolvedValue(null);
  m.saveKnowledge.mockResolvedValue({ result: { ok: true, status: 'saved' } });
  m.saveLegacyCapture.mockResolvedValue({ result: { ok: true, status: 'queued', canonical: { id: 'c1' } } });
  m.importChannelArticle.mockResolvedValue({ fallback: true });
});
afterEach(() => vi.unstubAllEnvs());

describe('composition: non-owner saves are canonical-only', () => {
  it('routes a non-owner to saveLegacyCapture even with the legacy-ingest flag off, before any legacy write', async () => {
    const out = await createKnowledgeService({}).save(payload(), { userId: OTHER });
    expect(out).toEqual({ result: { ok: true, status: 'queued', canonical: { id: 'c1' } } });
    expect(m.saveLegacyCapture).toHaveBeenCalledWith(payload(), expect.objectContaining({ userId: OTHER }));
    expect(m.saveKnowledge).not.toHaveBeenCalled();
    expect(m.importChannelArticle).not.toHaveBeenCalled();
    expect(m.guardLegacySave).not.toHaveBeenCalled();
  });
  it('a non-owner never reaches the legacy path even when the legacy consumer is retired', async () => {
    m.consumer.mockReturnValue({ active: false, code: 'LEGACY_KNOWLEDGE_RETIRED' });
    const out = await createKnowledgeService({}).save(payload(), { userId: OTHER });
    expect(out.result.status).toBe('queued'); expect(m.saveKnowledge).not.toHaveBeenCalled();
  });
  it('the owner is unchanged: legacy path when the flag is off, canonical when it is on', async () => {
    await createKnowledgeService({}).save(payload({ strategy: 'overwrite' }), { userId: OWNER });
    expect(m.saveKnowledge).toHaveBeenCalledTimes(1); expect(m.saveLegacyCapture).not.toHaveBeenCalled();
    expect(m.saveKnowledge.mock.calls[0][1]).toMatchObject({ userId: OWNER, ownerSideEffects: true });
    m.legacyV2.mockReturnValue(true);
    await createKnowledgeService({}).save(payload(), { userId: OWNER });
    expect(m.saveLegacyCapture).toHaveBeenCalledTimes(1);
  });
  it('an unscoped save (no user, OWNER_USER_ID unprovisioned) keeps the legacy path — the gate never widens it', async () => {
    vi.stubEnv('OWNER_USER_ID', '');
    await createKnowledgeService({}).save(payload(), {});
    expect(m.saveKnowledge).toHaveBeenCalledTimes(1); expect(m.saveLegacyCapture).not.toHaveBeenCalled();
  });
  it('fails closed: a resolved user with OWNER_USER_ID unprovisioned is canonical-only, never on the legacy path', async () => {
    vi.stubEnv('OWNER_USER_ID', '');
    await createKnowledgeService({}).save(payload(), { userId: OTHER });
    await createKnowledgeService({}).save(payload(), { userId: OWNER });
    expect(m.saveLegacyCapture).toHaveBeenCalledTimes(2); expect(m.saveKnowledge).not.toHaveBeenCalled();
  });
});

const { saveKnowledge: realSaveKnowledge } = await vi.importActual('../app/api/lib/services/knowledge-save.js');
describe('saveKnowledge: owner-only side effects', () => {
  let repo, fetchMock, classify, persistCanonical;
  beforeEach(() => {
    vi.stubEnv('INTEGRATION_TOKEN', 'synthetic-private'); vi.stubEnv('INBOX_TOKEN', 'synthetic-public'); vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', 'synthetic-public');
    fetchMock = vi.fn().mockResolvedValue({ ok: true }); vi.stubGlobal('fetch', fetchMock);
    repo = { getByUrl: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'row-1' }), enqueue: vi.fn().mockResolvedValue({ id: 'q-1' }) };
    classify = vi.fn(async () => ({ folder: '05-knowledge', tags: ['x'], one_line_summary: 'LLM' }));
    persistCanonical = vi.fn(async () => ({ canonicalId: 'canon-1', contentItemId: 'item-1' }));
  });
  afterEach(() => vi.unstubAllGlobals());
  const note = (deps) => realSaveKnowledge({ type: 'text', content: 'A note\nwith body', channel: 'web' },
    { repo, classifyContent: classify, persistCanonical, ...deps });

  it('non-owner: no vault write, no queue, no LLM; the row and canonical record are still written', async () => {
    const { result } = await note({ userId: OTHER, ownerSideEffects: false });
    expect(fetchMock).not.toHaveBeenCalled(); expect(repo.enqueue).not.toHaveBeenCalled(); expect(classify).not.toHaveBeenCalled();
    expect(repo.create).toHaveBeenCalledTimes(1); expect(repo.create.mock.calls[0][0]).toMatchObject({ userId: OTHER, tags: [] });
    expect(persistCanonical).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, status: 'saved', title: 'A note', folder: '00-inbox', tags: [] });
    expect(result.materialization).toEqual({ status: 'saved', sync_status: 'canonical_only', queue_id: null, direct_write_blocked_reason: 'non_owner' });
    expect(result.canonical.canonical_id).toBe('canon-1');
  });
  it('derives the gate from the environment when the caller does not pass it', async () => {
    vi.stubEnv('OWNER_USER_ID', OWNER);
    await note({ userId: OTHER });
    expect(fetchMock).not.toHaveBeenCalled(); expect(repo.enqueue).not.toHaveBeenCalled(); expect(classify).not.toHaveBeenCalled();
  });
  it('owner: unchanged — classification runs, direct write is attempted, queue on failure', async () => {
    vi.stubEnv('OWNER_USER_ID', OWNER);
    fetchMock.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    const { result } = await realSaveKnowledge({ type: 'text', content: 'A note', channel: 'web' },
      { repo, classifyContent: classify, generateTitle: async () => 'Title', userId: OWNER });
    expect(classify).toHaveBeenCalledTimes(1); expect(fetchMock).toHaveBeenCalledTimes(2); expect(repo.enqueue).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'queued', folder: '05-knowledge', tags: ['x'] });
    expect(result.materialization.sync_status).toBe('pending_sync');
  });
  it('non-owner URL save: extraction still runs, classification does not, bookmark folder stays inbox', async () => {
    const extract = vi.fn(async () => ({ title: 'Page', content: 'Body text', source_type: 'webpage' }));
    const { result } = await realSaveKnowledge({ type: 'url', content: 'https://example.org/p', channel: 'web' },
      { repo, classifyContent: classify, extractContent: extract, persistCanonical, userId: OTHER, ownerSideEffects: false });
    expect(extract).toHaveBeenCalledTimes(1); expect(classify).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
    expect(repo.enqueue).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'saved', title: 'Page', folder: '00-inbox', tags: [] });
    expect(result.obsidian_path).toMatch(/^00-inbox\/Page-\d{8}-/);
  });
});
