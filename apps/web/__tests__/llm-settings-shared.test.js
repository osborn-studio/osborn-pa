import { describe, it, expect } from 'vitest';
import { actionFor, testFailure, listFailure } from '../components/settings/llm/shared.js';

describe('action-oriented failure text (TokenHub learnings design §6)', () => {
  it('maps HTTP status + operation to a next step; 401/403 name the exact variable, never render undefined', () => {
    expect(actionFor('test', 401, { keyName: 'OPENAI_API_KEY' })).toBe('密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 `OPENAI_API_KEY` 后重新部署');
    expect(actionFor('list', 403, {})).toBe('密钥被拒绝：到 Vercel 更换该供应商的密钥变量后重新部署');
    expect(actionFor('test', 402, {})).toBe('供应商账户余额不足：先充值再测');
    expect(actionFor('test', 404, {})).toBe('该账号没有这个模型：先"测试连接并刷新列表"，再从列表重新选择');
    expect(actionFor('list', 404, {})).toBe('该供应商不提供模型列表接口：用内置建议或手动输入模型名');
    expect(actionFor('test', 429, {})).toContain('触发限流'); expect(actionFor('list', 429, {})).toBe('触发限流：等一分钟再试');
    expect(actionFor('test', 503, {})).toContain('供应商服务异常'); expect(actionFor('list', 408, {})).toBe('供应商服务异常：稍后再试');
    expect(actionFor('test', 400, {})).toBeNull(); expect(actionFor('test', null, {})).toBeNull();
    for (const op of ['test', 'list']) for (const st of [401, 402, 404, 429, 500]) expect(actionFor(op, st, {})).not.toContain('undefined');
  });
  it('testFailure / listFailure append the action after the class and HTTP code; timeouts and network errors get none', () => {
    expect(testFailure({ class: 'auth', last_code: 'LLM_HTTP_401' }, { keyName: 'ZHIPU_API_KEY' })).toBe('密钥被拒绝或无权限 · HTTP 401 → 密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 `ZHIPU_API_KEY` 后重新部署');
    expect(testFailure({ class: 'timeout', last_code: 'LLM_DEADLINE' })).toBe('超时');
    expect(listFailure({ ok: false, code: 'LLM_HTTP_404', class: 'bad_request' })).toBe('该供应商不支持列表接口 · HTTP 404 → 该供应商不提供模型列表接口：用内置建议或手动输入模型名');
    // "list interface unsupported" is a 404 reading only; a 402/400 must not claim it (then tell the user to recharge)
    const l402 = listFailure({ ok: false, code: 'LLM_HTTP_402', class: 'bad_request' }, { keyName: 'X' });
    expect(l402).toContain('先充值'); expect(l402).not.toContain('不支持列表接口');
    expect(listFailure({ ok: false, code: 'LLM_HTTP_400', class: 'bad_request' })).toBe('请求被拒绝（模型名或参数） · HTTP 400');
    expect(listFailure({ ok: false, code: 'LLM_PROVIDER_NOT_CONFIGURED' })).toBe('密钥未配置');
    expect(listFailure({ ok: false, code: 'LLM_TIMEOUT', class: 'timeout' })).toBe('超时');
  });
});
