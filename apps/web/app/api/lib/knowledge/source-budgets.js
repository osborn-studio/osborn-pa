// Trusted worker only. No provider invocation, retry, cleanup or public route.
import { getServiceSupabase } from './supabase.js';
import { SOURCE_IDS, MAX_SOURCE_CAP_FEN, validPrincipal, validProvider } from './source-policy-rollout.js';
const MAX_ACTUAL_FEN = 1000000000;
const knownErrors = new Set(['INVALID_BUDGET','IDEMPOTENCY_CONFLICT','POLICY_DISABLED','PROVIDER_MISMATCH','CAP_EXCEEDED','BUDGET_FROZEN','NOT_FOUND','START_ALREADY_RECORDED','MONTH_EXPIRED','TERMINAL_EVIDENCE_REQUIRED','SETTLEMENT_CONFLICT','NOT_STARTED','ALREADY_TERMINAL']);
const amountValid = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const evidenceValid = s => typeof s === 'string' && !/\s/.test(s) && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/.test(s);
export function createSourceBudgetWorker(database = getServiceSupabase()) {
  async function invoke(name, { userId, id }, args = {}) {
    if (!validPrincipal(userId) || !validPrincipal(id)) throw new Error('INVALID_BUDGET');
    const { data, error } = await database.rpc(`knowledge_source_budget_${name}`, { p_user: userId, p_id: id, ...args });
    if (error) throw new Error(knownErrors.has(error.message) ? error.message : 'BUDGET_UNAVAILABLE');
    if (!data) throw new Error('BUDGET_UNAVAILABLE');
    return data;
  }
  return {
    async reserve(input) {
      if (!SOURCE_IDS.includes(input.source) || !validProvider(input.provider) || !['ocr','asr'].includes(input.operation)
        || !amountValid(input.amount, MAX_SOURCE_CAP_FEN) || input.amount === 0) throw new Error('INVALID_BUDGET');
      return invoke('reserve', input, { p_source:input.source,p_provider:input.provider,p_operation:input.operation,p_amount:input.amount });
    },
    // Only a received call_authorized:true grants ONE invocation. Lost response
    // means no invocation/retry; reconcile. Repeated start raises an error.
    start: input => invoke('start', input),
    async settle(input) {
      if (!amountValid(input.actual, MAX_ACTUAL_FEN) || !evidenceValid(input.evidence)
        || !['charged','no_charge'].includes(input.outcome) || (input.outcome === 'no_charge' && input.actual !== 0)
        || (input.outcome === 'charged' && input.actual === 0)) throw new Error('INVALID_BUDGET');
      return invoke('settle', input, {p_actual:input.actual,p_outcome:input.outcome,p_evidence:input.evidence});
    },
    async release(input) {
      if (input.evidence != null && !evidenceValid(input.evidence)) throw new Error('INVALID_BUDGET');
      return invoke('release', input, {p_evidence:input.evidence ?? null});
    },
  };
}
