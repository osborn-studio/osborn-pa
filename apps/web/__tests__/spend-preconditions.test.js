// Deploy precondition decision logic for spend admission (design §3.5): which enabled task models
// lack prices, which granted users lack llm_text / embedding limits, and that the result never
// carries user ids, prices or config bodies. The script around it is exercised against a real
// database by scripts/test-llm-spend-wiring-db.mjs.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { evaluateSpendPreconditions, unpricedTaskModels, usersMissingLimits, PRICES_REQUIRED, LIMIT_ROWS_REQUIRED } from '../app/api/lib/llm/spend-preconditions.js';
import { SEED } from '../app/api/lib/llm/seed.js';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/spend-preconditions/${name}.json`, import.meta.url), 'utf8'));

describe('unpricedTaskModels', () => {
  it('names enabled models used by a task with a missing input or output price, with their tasks; disabled or unused models are ignored', () => {
    expect(unpricedTaskModels(fixture('unpriced').config)).toEqual([
      { model_id: 'dashscope_cn:qwen-turbo', tasks: ['classify'] },
      { model_id: 'openai:gpt-4o-mini', tasks: ['classify', 'title'] },
    ]);
    expect(unpricedTaskModels(fixture('ready').config)).toEqual([]);
    expect(unpricedTaskModels({})).toEqual([]);
    expect(unpricedTaskModels(null)).toEqual([]);
  });
  it('the seed configuration is unpriced for every task (why the check exists)', () => {
    const unpriced = unpricedTaskModels(SEED);
    expect(unpriced.map(m => m.model_id)).toEqual(Object.keys(SEED.models).filter(id => Object.values(SEED.tasks).some(t => t.models.includes(id))).sort());
    expect(new Set(unpriced.flatMap(m => m.tasks))).toEqual(new Set(Object.keys(SEED.tasks)));
  });
  it('a zero price counts as priced (free tier), a negative or non-numeric one does not', () => {
    const cfg = m => ({ models: { x: { enabled: true, price: m } }, tasks: { t: { models: ['x'] } } });
    expect(unpricedTaskModels(cfg({ input: 0, output: 0 }))).toEqual([]);
    expect(unpricedTaskModels(cfg({ input: -1, output: 0 }))).toHaveLength(1);
    expect(unpricedTaskModels(cfg({ input: '1', output: 0 }))).toHaveLength(1);
    expect(unpricedTaskModels(cfg(undefined))).toHaveLength(1);
  });
});

describe('usersMissingLimits', () => {
  it('counts granted users without both required meters, per meter, deduplicating grants and ignoring ungranted users', () => {
    const f = fixture('unpriced');
    expect(usersMissingLimits(f.grants, f.limits)).toEqual({ granted_users: 3, missing_users: 2, missing_by_meter: { llm_text: 1, embedding: 2 } });
    const r = fixture('ready');
    expect(usersMissingLimits(r.grants, r.limits)).toEqual({ granted_users: 2, missing_users: 0, missing_by_meter: { llm_text: 0, embedding: 0 } });
    expect(usersMissingLimits([], [])).toEqual({ granted_users: 0, missing_users: 0, missing_by_meter: { llm_text: 0, embedding: 0 } });
  });
});

describe('evaluateSpendPreconditions', () => {
  it('reports both problems with the stable messages and only non-sensitive detail', () => {
    const r = evaluateSpendPreconditions(fixture('unpriced'));
    expect(r.ok).toBe(false);
    expect(r.problems.map(p => [p.code, p.message])).toEqual([['LLM_MODEL_PRICES_REQUIRED', PRICES_REQUIRED], ['SPEND_LIMIT_ROWS_REQUIRED', LIMIT_ROWS_REQUIRED]]);
    const text = JSON.stringify(r);
    for (const secret of ['u-owner', 'u-b', 'u-c', '500000', '2000000', 'pa-llm-config-v1']) expect(text).not.toContain(secret);
    expect(r.summary).toEqual({ task_models_checked: 4, granted_users: 3 });
  });
  it('passes a priced configuration with fully limited granted users', () => {
    expect(evaluateSpendPreconditions(fixture('ready'))).toEqual({ ok: true, problems: [], summary: { task_models_checked: 3, granted_users: 2 } });
  });
  it('a database without grants (fresh install) only needs prices', () => {
    const r = evaluateSpendPreconditions({ config: fixture('ready').config, grants: [], limits: [] });
    expect(r.ok).toBe(true);
    expect(evaluateSpendPreconditions({ config: SEED, grants: [], limits: [] }).problems.map(p => p.code)).toEqual(['LLM_MODEL_PRICES_REQUIRED']);
  });
});
