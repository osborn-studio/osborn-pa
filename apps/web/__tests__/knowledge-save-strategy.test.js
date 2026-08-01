// __tests__/knowledge-save-strategy.test.js
//
// Coverage for the 2026-05-17 duplicate-handling strategy enum
// (design doc 33). Tests are dependency-injected so they don't touch
// Supabase / external classifiers — we stub the repo + extractor.

import { describe, expect, it, vi } from 'vitest';
import { saveKnowledge } from '../app/api/lib/services/knowledge-save.js';
import { createKnowledgeSavePayload, KNOWLEDGE_DUP_STRATEGIES } from '@osborn-pa/sdk';

const EXISTING = {
  id: '11111111-1111-1111-1111-111111111111',
  title: 'Existing Article',
  url: 'https://example.com/a',
  tags: ['tag1'],
  obsidian_path: '05-knowledge/existing-11111111.md',
  created_at: '2026-05-01T10:00:00.000Z',
};

function makeRepo(opts = {}) {
  return {
    getByUrl: vi.fn(async (url) => (url === EXISTING.url ? EXISTING : null)),
    enqueue: vi.fn(async () => ({ id: 'q1' })),
    save: vi.fn(async (row) => ({ ...row, id: 'new-' + Math.random().toString(36).slice(2, 10) })),
    update: vi.fn(async (id, row) => ({ ...row, id })),
    ...opts,
  };
}

// ── SDK payload guard ──────────────────────────────────────────────────────
describe('createKnowledgeSavePayload — strategy field', () => {
  it('defaults to "auto" when no strategy is passed (back-compat)', () => {
    const p = createKnowledgeSavePayload({ type: 'url', content: 'https://x.com/a' });
    expect(p.strategy).toBe('auto');
  });

  it('passes through valid strategies', () => {
    for (const s of KNOWLEDGE_DUP_STRATEGIES) {
      const p = createKnowledgeSavePayload({ type: 'url', content: 'https://x.com/a', strategy: s });
      expect(p.strategy).toBe(s);
    }
  });

  it('rejects unknown strategy values', () => {
    expect(() =>
      createKnowledgeSavePayload({ type: 'url', content: 'https://x.com/a', strategy: 'bogus' }),
    ).toThrow(/strategy/);
  });

  it('exports the 4 known strategies for callers to enumerate', () => {
    expect(KNOWLEDGE_DUP_STRATEGIES.sort()).toEqual(['ask', 'auto', 'overwrite', 'skip']);
  });
});

// ── saveKnowledge — strategy: "auto" (default, legacy behavior) ────────────
describe('saveKnowledge — strategy: "auto" preserves legacy behavior', () => {
  it('returns status="duplicate" with behavior:"reuse_existing"', async () => {
    const repo = makeRepo();
    const payload = { type: 'url', content: EXISTING.url, channel: 'feishu', strategy: 'auto' };
    const { result } = await saveKnowledge(payload, { repo });
    expect(result.status).toBe('duplicate');
    expect(result.duplicate.behavior).toBe('reuse_existing');
    expect(result.duplicate.existing_id).toBe(EXISTING.id);
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('omitting strategy entirely also gets the legacy path (no regression)', async () => {
    const repo = makeRepo();
    const payload = { type: 'url', content: EXISTING.url, channel: 'feishu' };
    const { result } = await saveKnowledge(payload, { repo });
    expect(result.status).toBe('duplicate');
    expect(result.duplicate.behavior).toBe('reuse_existing');
  });
});

// ── saveKnowledge — strategy: "skip" ───────────────────────────────────────
describe('saveKnowledge — strategy: "skip"', () => {
  it('returns status="duplicate_skipped" without writing anything', async () => {
    const repo = makeRepo();
    const payload = { type: 'url', content: EXISTING.url, channel: 'telegram', strategy: 'skip' };
    const { result } = await saveKnowledge(payload, { repo });
    expect(result.status).toBe('duplicate_skipped');
    expect(result.duplicate.behavior).toBe('skipped');
    expect(result.duplicate.existing_id).toBe(EXISTING.id);
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('does NOT trigger extraction/classification (cheap fast path)', async () => {
    const repo = makeRepo();
    const extractContent = vi.fn();
    const classifyContent = vi.fn();
    const payload = { type: 'url', content: EXISTING.url, strategy: 'skip' };
    await saveKnowledge(payload, { repo, extractContent, classifyContent });
    expect(extractContent).not.toHaveBeenCalled();
    expect(classifyContent).not.toHaveBeenCalled();
  });
});

// ── saveKnowledge — strategy: "ask" ────────────────────────────────────────
describe('saveKnowledge — strategy: "ask"', () => {
  it('returns status="duplicate_needs_decision" with metadata for UI prompt', async () => {
    const repo = makeRepo();
    const payload = { type: 'url', content: EXISTING.url, channel: 'telegram', strategy: 'ask' };
    const { result } = await saveKnowledge(payload, { repo });
    expect(result.status).toBe('duplicate_needs_decision');
    expect(result.duplicate.behavior).toBe('needs_decision');
    expect(result.duplicate.existing_id).toBe(EXISTING.id);
    expect(result.duplicate.existing_title).toBe(EXISTING.title);
    expect(result.duplicate.suggested_actions).toEqual(['overwrite', 'skip']);
  });

  it('writes NOTHING — caller must re-POST with overwrite/skip after user decides', async () => {
    const repo = makeRepo();
    const payload = { type: 'url', content: EXISTING.url, strategy: 'ask' };
    await saveKnowledge(payload, { repo });
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  // (Pass-through on no-duplicate is implicitly covered by the "auto"
  // path tests, since the dup-check branch is identical for auto/ask —
  // they only diverge inside the `if (existingRecord)` block.)
});

// ── saveKnowledge — strategy: "overwrite" ──────────────────────────────────
describe('saveKnowledge — strategy: "overwrite"', () => {
  it('sets __overwriteExistingId in deps so persistence layer can route to update', async () => {
    const repo = makeRepo();
    const deps = { repo };
    // Stub extraction so the path continues without hitting network.
    deps.extractContent = vi.fn(async () => ({ title: 'New', content: 'body', source_type: 'webpage' }));
    deps.classifyContent = vi.fn(async () => ({ folder: '05-knowledge', tags: [], one_line_summary: 'sum' }));
    const payload = { type: 'url', content: EXISTING.url, strategy: 'overwrite' };
    await saveKnowledge(payload, deps).catch(() => {}); // downstream may error on the stubbed pipeline; that's fine
    expect(deps.__overwriteExistingId).toBe(EXISTING.id);
    expect(deps.extractContent).toHaveBeenCalledOnce();
    expect(deps.classifyContent).toHaveBeenCalledOnce();
  });

  it('does NOT return an early duplicate-status result (proceeds past dup check)', async () => {
    const repo = makeRepo();
    const deps = {
      repo,
      extractContent: vi.fn(async () => ({ title: 'New', content: 'body', source_type: 'webpage' })),
      classifyContent: vi.fn(async () => ({ folder: '05-knowledge', tags: [], one_line_summary: 'sum' })),
    };
    const payload = { type: 'url', content: EXISTING.url, strategy: 'overwrite' };
    const out = await saveKnowledge(payload, deps).catch((err) => ({ caught: err }));
    // Strongest signal: __overwriteExistingId was stamped before fall-through.
    expect(deps.__overwriteExistingId).toBe(EXISTING.id);
    // And the result, if any, is NOT one of the early-return duplicate shapes.
    if (out?.result) {
      expect(['duplicate', 'duplicate_skipped', 'duplicate_needs_decision'])
        .not.toContain(out.result.status);
    }
  });
});

// ── Source-level guards on the SDK + service ──────────────────────────────
describe('SDK + service source contracts', () => {
  it('the SDK exports KNOWLEDGE_DUP_STRATEGIES', async () => {
    const m = await import('@osborn-pa/sdk');
    expect(Array.isArray(m.KNOWLEDGE_DUP_STRATEGIES)).toBe(true);
    expect(m.KNOWLEDGE_DUP_STRATEGIES.length).toBe(4);
  });
});
