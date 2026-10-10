// P6-a account deletion orchestrator (plan docs/superpowers/plans/2026-10-10-second-user-p6a.md §4–5).
// Drives public.account_erase_step through the persisted steps of public.user_deletion, so a crash or a
// stop at any point resumes from the recorded step. Every database call is a service-role RPC (no table
// reads). The ledger tombstone is written with the intent persisted before the call (target epoch + UUID
// operation id) and replayed unchanged, so a lost acknowledgement never asks the ledger for N+2.
// Logs carry step names and row counts only, never content.

export const ERASE_STEPS = Object.freeze(['fenced', 'drained', 'brain_cleared', 'pa_erased', 'auth_erased', 'ledger_tombstoned', 'completed']);

/** Codes that stop the run for the operator (not retried here). */
export const OPERATOR_STOPS = Object.freeze(['BRAIN_ERASE_REQUIRED', 'NOT_FOUND', 'STEP_OUT_OF_ORDER', 'LEDGER_EPOCH_MISMATCH']);

export class AccountEraseStop extends Error {
  constructor(code, status) { super(code); this.name = 'AccountEraseStop'; this.code = code; this.status = status; }
}

const counts = status => {
  const detail = status?.detail || {};
  const pick = key => (detail[key] && typeof detail[key] === 'object' ? Object.values(detail[key]).reduce((a, n) => a + (Number(n) || 0), 0) : undefined);
  return { pa_erased_rows: pick('pa_erased'), late_rows: pick('late_rows_before_auth'), late_rows_completion: pick('late_rows_before_completion') };
};

/**
 * @param {object} o
 * @param {(fn: string, args: object) => Promise<object>} o.rpc  service-role RPC returning the function's jsonb
 * @param {{ latest: (user: string) => Promise<number>, advance: (user: string, epoch: number, operationId: string) => Promise<number> }} o.ledger
 * @param {string} o.user
 * @param {(ms: number) => Promise<void>} [o.sleep]
 * @param {(event: object) => void} [o.log]
 * @param {number} [o.drainTimeoutMs] how long DRAIN_WAIT may last before stopping (default 30 minutes)
 */
export async function runAccountErase({ rpc, ledger, user, sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {}, drainTimeoutMs = 30 * 60 * 1000 }) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(user))) throw new AccountEraseStop('INVALID_INPUT');
  let status = await rpc('account_erase_status', { p_user: user });
  if (!status?.ok) throw new AccountEraseStop(status?.code || 'NOT_FOUND', status);
  const drainStarted = Date.now();
  // `transitions` bounds real step attempts only; DRAIN_WAIT polling is bounded by drainTimeoutMs instead.
  for (let transitions = 0; status.step !== 'completed';) {
    if (transitions > 50) throw new AccountEraseStop('ERASE_LOOP_LIMIT', status);
    const next = ERASE_STEPS[ERASE_STEPS.indexOf(status.step) + 1];
    if (!next) throw new AccountEraseStop('UNKNOWN_STEP', status);
    if (next === 'ledger_tombstoned') {
      if (status.ledger_target_epoch == null) {
        const latest = await ledger.latest(user);
        status = await rpc('account_erase_ledger_intent', { p_user: user, p_target_epoch: latest + 1 });
        if (!status?.ok) throw new AccountEraseStop(status?.code || 'LEDGER_INTENT_FAILED', status);
      }
      const epoch = await ledger.advance(user, status.ledger_target_epoch, status.ledger_operation_id);
      status = await rpc('account_erase_record_ledger', { p_user: user, p_epoch: epoch });
      if (!status?.ok) throw new AccountEraseStop(status?.code || 'LEDGER_RECORD_FAILED', status);
      log({ step: 'ledger_tombstoned', epoch });
      transitions += 1;
      continue;
    }
    const result = await rpc('account_erase_step', { p_user: user, p_step: next });
    if (result?.ok) { status = result; transitions += 1; log({ step: next, ...counts(result) }); continue; }
    if (result?.code === 'DRAIN_WAIT') {
      if (Date.now() - drainStarted > drainTimeoutMs) throw new AccountEraseStop('DRAIN_TIMEOUT', result);
      const wait = Math.min(60, Math.max(1, Number(result.retry_after) || 5)) * 1000;
      log({ step: 'drained', waiting_ms: wait });
      await sleep(wait);
      continue;
    }
    throw new AccountEraseStop(result?.code || 'STEP_FAILED', result);
  }
  log({ step: 'completed' });
  return status;
}
