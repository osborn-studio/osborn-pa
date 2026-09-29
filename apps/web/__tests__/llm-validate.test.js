import { describe, it, expect } from 'vitest';
import { TASKS } from '../app/api/lib/llm/tasks.js';
import { SEED } from '../app/api/lib/llm/seed.js';
import { validateConfig } from '../app/api/lib/llm/validate.js';

const clone = () => structuredClone(SEED);
const invalid = mutate => { const c = clone(); mutate(c); try { validateConfig(c); } catch (e) { return e.details; } throw new Error('expected invalid'); };

describe('llm config validation', () => {
  it('accepts the seed and deep-freezes the result', () => {
    const v = validateConfig(clone());
    expect(Object.isFrozen(v.tasks.polish.models)).toBe(true);
    expect(Object.keys(v.tasks).sort()).toEqual(Object.keys(TASKS).sort());
  });
  it('seed reproduces current routing; only polish changes', () => {
    expect(SEED.tasks.polish.models).toEqual(['dashscope_cn:qwen-flash', 'openai:gpt-4o-mini']);
    expect(SEED.tasks.classify.models).toEqual(['openai:gpt-4o-mini', 'dashscope_cn:qwen-turbo', 'gemini:gemini-2.0-flash']);
    expect(SEED.tasks.grain.models).toEqual(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo']);
    expect(SEED.tasks.digest.models).toEqual(['openai:gpt-4o-mini-2024-07-18']);
    expect(SEED.models['openai:gpt-4o-mini-2024-07-18'].expect_response_model).toBe('gpt-4o-mini-2024-07-18');
    for (const t of ['portal_translate', 'reschedule', 'voice_command', 'translate']) expect(SEED.tasks[t].models).toEqual(['openai:gpt-4o-mini']);
    for (const m of Object.values(SEED.models)) expect(m.price).toEqual({ version: 1, input: null, output: null });
  });
  it('rejects providers outside the catalog and any URL or variable field', () => {
    expect(invalid(c => { c.models['x:y'] = { ...c.models['openai:gpt-4o-mini'], provider: 'x', name: 'y' }; })).toContain('models.x:y.provider');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].base = 'https://evil.example'; })).toContain('models.openai:gpt-4o-mini.base');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].key = 'JINA_API_KEY'; })).toContain('models.openai:gpt-4o-mini.key');
  });
  it('rejects duplicates, disabled or unknown models, capability mismatches and artifact fallbacks', () => {
    expect(invalid(c => { c.tasks.polish.models = ['openai:gpt-4o-mini', 'openai:gpt-4o-mini']; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.models['dashscope_cn:qwen-flash'].enabled = false; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.tasks.polish.models = ['nope:model']; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].stream = false; })).toContain('tasks.translate.models');
    expect(invalid(c => { c.tasks.digest.models = ['openai:gpt-4o-mini-2024-07-18', 'openai:gpt-4o-mini']; })).toContain('tasks.digest.models');
    expect(invalid(c => { c.tasks.digest.deadline_ms = 50001; })).toContain('tasks.digest.deadline_ms');
    expect(invalid(c => { c.models['openai:gpt-4o-mini-2024-07-18'].expect_response_model = null; })).toContain('tasks.digest.models');
    expect(invalid(c => { c.models['gemini:gemini-2.0-flash'].json_mode = true; })).toContain('models.gemini:gemini-2.0-flash.json_mode');
    expect(invalid(c => { c.models['gemini:gemini-2.0-flash'].stream = true; })).toContain('models.gemini:gemini-2.0-flash.stream');
    expect(invalid(c => { c.tasks.polish.temperature = 3; })).toContain('tasks.polish.temperature');
    expect(invalid(c => { delete c.tasks.polish; })).toContain('tasks.polish');
    expect(invalid(c => { c.tasks.extra = c.tasks.polish; })).toContain('tasks.extra');
  });
});
