import { describe, expect, it } from 'vitest';
import { eligibility } from '../components/settings/llm/task-eligibility.js';
import { TASKS } from '../app/api/lib/llm/tasks.js';

const model = o => ({ provider: 'dashscope_cn', name: 'qwen-flash', enabled: true, context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: true, stream: true, expect_response_model: null, price: { version: 1, input: 150000, output: 1500000 }, ...o });
const task = o => ({ models: [], temperature: 0.2, max_tokens: 500, attempt_timeout_ms: 30000, deadline_ms: 60000, ...o });

describe('task eligibility (mirrors validate.js, page-side explanation only)', () => {
  it('accepts an enabled, priced model whose output limit covers the task', () => {
    expect(eligibility('dashscope_cn:qwen-flash', model(), 'polish', task(), TASKS.polish)).toEqual({ ok: true, reasons: [] });
  });
  it('reports a disabled model', () => {
    expect(eligibility('m', model({ enabled: false }), 'polish', task(), TASKS.polish).reasons).toEqual(['已停用']);
  });
  it.each([{ input: null, output: 1 }, { input: 1, output: null }, { input: null, output: null }])('reports a missing price %j', price => {
    expect(eligibility('m', model({ price: { version: 1, ...price } }), 'polish', task(), TASKS.polish).reasons).toEqual(['缺价格']);
  });
  it('applies the output-limit rule to every task, with both numbers in the reason', () => {
    for (const [name, spec] of Object.entries(TASKS)) {
      const r = eligibility('m', model({ max_output_tokens: 4096 }), name, task({ max_tokens: 6000 }), spec);
      expect(r.ok).toBe(false);
      expect(r.reasons).toContain('输出上限 4096 < 任务 6000');
    }
    expect(eligibility('m', model({ max_output_tokens: 6000 }), 'polish', task({ max_tokens: 6000 }), TASKS.polish).ok).toBe(true);
  });
  it('requires streaming only for the stream-output task', () => {
    expect(eligibility('m', model({ stream: false }), 'translate', task({ max_tokens: 100 }), TASKS.translate).reasons).toEqual(['不支持流式']);
    expect(eligibility('m', model({ stream: false }), 'polish', task(), TASKS.polish).ok).toBe(true);
    expect(eligibility('m', model({ stream: false }), 'digest', task({ max_tokens: 100, models: [] }), { ...TASKS.digest, requireResponseModel: false }).ok).toBe(true);
  });
  it('requires an expected response model only where the task demands it', () => {
    expect(eligibility('m', model(), 'digest', task({ max_tokens: 6000 }), TASKS.digest).reasons).toEqual(['未填返回模型名']);
    expect(eligibility('m', model({ expect_response_model: 'qwen-flash' }), 'digest', task({ max_tokens: 6000 }), TASKS.digest).ok).toBe(true);
    expect(eligibility('m', model(), 'grain', task(), TASKS.grain).ok).toBe(true);
  });
  it('lists every failing rule, in table order', () => {
    const r = eligibility('m', model({ enabled: false, stream: false, max_output_tokens: 10, price: { version: 1, input: null, output: null } }), 'translate', task({ max_tokens: 100 }), TASKS.translate);
    expect(r.reasons).toEqual(['已停用', '缺价格', '输出上限 10 < 任务 100', '不支持流式']);
  });
  it('recomputes when the task max_tokens changes', () => {
    expect(eligibility('m', model(), 'polish', task({ max_tokens: 8192 }), TASKS.polish).ok).toBe(true);
    expect(eligibility('m', model(), 'polish', task({ max_tokens: 8193 }), TASKS.polish).reasons).toEqual(['输出上限 8192 < 任务 8193']);
  });
  it('treats a missing model as ineligible without throwing', () => {
    expect(eligibility('gone', undefined, 'polish', task(), TASKS.polish)).toEqual({ ok: false, reasons: ['模型不存在'] });
  });
});
