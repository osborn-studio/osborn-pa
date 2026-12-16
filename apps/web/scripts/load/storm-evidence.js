// Shared by k6 and the offline regression tests. A missing response can hide a committed write.
const retryable = new Set(['HTTP_0', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_504', 'TEMPORARILY_UNAVAILABLE', 'IDEMPOTENCY_PENDING']);

export class StormEvidence {
  constructor() {
    this.ids = new Set();
    this.transient = false;
    this.permanent = false;
  }
  observe(outcome) {
    const id = outcome.result?.goal?.id;
    if (outcome.ok && typeof id === 'string' && id.length > 0) {
      this.ids.add(id);
      return null;
    }
    const code = outcome.code || 'BAD_GOAL_ID';
    if (retryable.has(code)) this.transient = true;
    else this.permanent = true;
    return code;
  }
  shouldRetry(attempt) {
    return attempt < 5 && this.ids.size === 0 && this.transient && !this.permanent;
  }
}
