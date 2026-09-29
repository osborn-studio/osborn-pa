// Sanitized LLM failure classes (design §6). Upstream response text is never carried.
export const ERROR_CLASSES = Object.freeze(['aborted', 'rate_limited', 'server_error', 'timeout', 'network',
  'invalid_output', 'truncated', 'refused', 'auth', 'bad_request', 'config']);
export const FALLBACK_CLASSES = new Set(['rate_limited', 'server_error', 'timeout', 'network',
  'invalid_output', 'truncated', 'auth', 'bad_request']);
export class LLMError extends Error {
  constructor(code, cls = 'config', status = 503, extra = {}) {
    super(code);
    this.code = code; this.cls = cls; this.status = status;
    Object.assign(this, extra);
  }
}
export function httpClass(status) {
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status === 401 || status === 403) return 'auth';
  return 'bad_request';
}
