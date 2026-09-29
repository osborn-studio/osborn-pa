import { describe, it, expect } from 'vitest';
import { LLMError, httpClass, FALLBACK_CLASSES, ERROR_CLASSES } from '../app/api/lib/llm/errors.js';

describe('llm errors', () => {
  it('maps HTTP status to a sanitized class', () => {
    expect(httpClass(429)).toBe('rate_limited');
    expect(httpClass(503)).toBe('server_error');
    expect(httpClass(401)).toBe('auth');
    expect(httpClass(403)).toBe('auth');
    expect(httpClass(400)).toBe('bad_request');
  });
  it('never falls back on abort, refusal or config errors', () => {
    for (const c of ['aborted', 'refused', 'config']) expect(FALLBACK_CLASSES.has(c)).toBe(false);
    for (const c of ['rate_limited', 'server_error', 'timeout', 'network', 'invalid_output', 'truncated', 'auth', 'bad_request']) expect(FALLBACK_CLASSES.has(c)).toBe(true);
  });
  it('carries code, class and status only', () => {
    const e = new LLMError('LLM_ALL_FAILED', 'server_error', 502);
    expect([e.message, e.code, e.cls, e.status]).toEqual(['LLM_ALL_FAILED', 'LLM_ALL_FAILED', 'server_error', 502]);
    expect(ERROR_CLASSES).toContain(e.cls);
  });
});
