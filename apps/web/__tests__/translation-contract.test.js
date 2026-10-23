import { describe, it, expect, vi, beforeEach } from 'vitest';
import { translationContract, recipeForContract } from '../app/api/lib/knowledge/translation-artifacts.js';
import { resolveTask } from '../app/api/lib/llm/client.js';

const CURRENT = 'bilingual-v1:bcb3b71683b8661864d5b7a5ad9d840c4b7e751b9bb8c4bf056b0f238dcb3f70';
beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', 'sk'); });
describe('translation contract from snapshot', () => {
  it('reproduces the current recipe byte-for-byte under the seed', async () => {
    const s = await resolveTask('translate');
    expect(recipeForContract(translationContract(s.attempts[0]))).toBe(CURRENT);
  });
  it('the accounting-only stream_usage flag never enters the recipe (design §5.1)', async () => {
    const a = (await resolveTask('translate')).attempts[0];
    for (const flag of [true, false]) expect(recipeForContract(translationContract({ ...a, stream_usage: flag }))).toBe(CURRENT);
  });
  it('changes the recipe when model, temperature or max_tokens change', async () => {
    const a = (await resolveTask('translate')).attempts[0];
    for (const o of [{ name: 'gpt-4.1-mini' }, { params: { ...a.params, temperature: 0.2 } }, { params: { ...a.params, max_tokens: 8000 } }]) {
      expect(recipeForContract(translationContract({ ...a, ...o }))).not.toBe(CURRENT);
    }
  });
});
