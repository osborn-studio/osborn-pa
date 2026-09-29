import { describe, it, expect, vi, beforeEach } from 'vitest';
import { digestContract, digestRecipe, digestProvenance } from '../app/api/lib/knowledge/digest-artifacts.js';
import { resolveTask } from '../app/api/lib/llm/client.js';

const RECIPE = 'digest-v2:eaf0b7d5dc05dc45c306bfa5dcd46bfc1999fa41f9328d741de20f5843bd37c4';
const PROMPT_HASH = '95d0cef94f4584a320353de252156d50a0d4f9bf6cb76e4884b3a13785c7a8c8';
beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', 'sk'); });
describe('digest contract from snapshot', () => {
  it('reproduces the current recipe and provenance under the seed', async () => {
    const a = (await resolveTask('digest')).attempts[0];
    expect(digestRecipe(digestContract(a))).toBe(RECIPE);
    expect(digestProvenance(digestContract(a))).toEqual({ recipe_version: RECIPE, provider: 'openai', model: 'gpt-4o-mini-2024-07-18', prompt_hash: PROMPT_HASH });
  });
  it('json_needs_keyword changes recipe and prompt_hash; json_mode changes only the recipe', async () => {
    const a = (await resolveTask('digest')).attempts[0];
    const kw = digestProvenance(digestContract({ ...a, json_needs_keyword: true }));
    expect(kw.recipe_version).not.toBe(RECIPE); expect(kw.prompt_hash).not.toBe(PROMPT_HASH);
    const jm = digestProvenance(digestContract({ ...a, json_mode: false }));
    expect(jm.recipe_version).not.toBe(RECIPE); expect(jm.prompt_hash).toBe(PROMPT_HASH);
  });
});
