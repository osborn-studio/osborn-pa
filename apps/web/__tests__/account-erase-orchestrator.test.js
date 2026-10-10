import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { runAccountErase, AccountEraseStop, ERASE_STEPS } from '../app/api/lib/account-erase/orchestrator.js';

const USER = '11111111-2222-4333-8444-555555555555';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** In-memory stand-in for the account_erase_* RPCs, following the migration's rules. */
function fakeDb({ startStep = 'fenced', drainWaits = 0, brain = 'never_enrolled', failRecordOnce = false } = {}) {
  const row = { user_id: USER, step: startStep, brain_state: 'unknown', ledger_target_epoch: null, ledger_operation_id: null, ledger_epoch: null, detail: {} };
  let waits = drainWaits, recordFailures = failRecordOnce ? 1 : 0;
  const snap = extra => ({ ...row, ...extra });
  const calls = [];
  const rpc = async (fn, args) => {
    calls.push([fn, args]);
    if (args.p_user !== USER) return { ok: false, code: 'NOT_FOUND' };
    if (fn === 'account_erase_status') return snap({ ok: true });
    if (fn === 'account_erase_step') {
      const cur = ERASE_STEPS.indexOf(row.step), target = ERASE_STEPS.indexOf(args.p_step);
      if (target <= cur) return snap({ ok: true, already: true });
      if (target !== cur + 1) return snap({ ok: false, code: 'STEP_OUT_OF_ORDER' });
      if (args.p_step === 'drained' && waits > 0) { waits -= 1; return snap({ ok: false, code: 'DRAIN_WAIT', retry_after: 2 }); }
      if (args.p_step === 'brain_cleared') {
        if (brain !== 'never_enrolled') { row.brain_state = 'erase_required'; return snap({ ok: false, code: 'BRAIN_ERASE_REQUIRED' }); }
        row.brain_state = 'never_enrolled';
      }
      if (args.p_step === 'pa_erased') row.detail.pa_erased = { 'public.saved_urls': 3, 'public.goals': 2 };
      if (args.p_step === 'ledger_tombstoned') return snap({ ok: false, code: 'LEDGER_RECORD_REQUIRED' });
      row.step = args.p_step;
      return snap({ ok: true });
    }
    if (fn === 'account_erase_ledger_intent') {
      if (row.step !== 'auth_erased') return snap({ ok: false, code: 'STEP_OUT_OF_ORDER' });
      if (row.ledger_target_epoch == null) { row.ledger_target_epoch = args.p_target_epoch; row.ledger_operation_id = randomUUID(); }
      return snap({ ok: true });
    }
    if (fn === 'account_erase_record_ledger') {
      if (recordFailures > 0) { recordFailures -= 1; throw new Error('connection lost before PA recorded the epoch'); }
      if (row.step !== 'auth_erased' || row.ledger_target_epoch !== args.p_epoch) return snap({ ok: false, code: 'LEDGER_EPOCH_MISMATCH' });
      row.ledger_epoch = args.p_epoch; row.step = 'ledger_tombstoned';
      return snap({ ok: true });
    }
    throw new Error(`unexpected rpc ${fn}`);
  };
  return { rpc, row, calls };
}

/** Ledger following LEDGER-CONTRACT.md: UUID operation ids, same operation + same epoch replays, same operation + other epoch refused. */
function fakeLedger({ latest = 4, loseAckOnce = false } = {}) {
  let epoch = latest, lose = loseAckOnce ? 1 : 0;
  const ops = new Map(), advances = [];
  return {
    advances, ops,
    async latest() { return epoch; },
    async advance(user, target, operationId) {
      advances.push([target, operationId]);
      if (!UUID_RE.test(String(operationId))) throw new Error('LEDGER_UNAVAILABLE: operation_id must be a UUID');
      if (ops.has(operationId)) {
        if (ops.get(operationId) !== target) throw new Error('LEDGER_UNAVAILABLE: operation replayed with another epoch');
        return target;
      }
      if (target !== epoch + 1) throw new Error('LEDGER_UNAVAILABLE: expected_prev_epoch mismatch');
      epoch = target; ops.set(operationId, target);
      if (lose > 0) { lose -= 1; throw new Error('acknowledgement lost after the ledger persisted the advance'); }
      return target;
    },
  };
}

describe('account erase orchestrator', () => {
  it('runs every step to completed, waiting out the drain floor', async () => {
    const db = fakeDb({ drainWaits: 2 }), ledger = fakeLedger(), slept = [], events = [];
    const status = await runAccountErase({ rpc: db.rpc, ledger, user: USER, sleep: async ms => { slept.push(ms); }, log: e => events.push(e) });
    expect(status.step).toBe('completed');
    expect(slept).toEqual([2000, 2000]);
    expect(db.row.ledger_epoch).toBe(5);
    expect(ledger.advances).toEqual([[5, db.row.ledger_operation_id]]);
    expect(events.find(e => e.step === 'pa_erased').pa_erased_rows).toBe(5);
    expect(JSON.stringify(events)).not.toMatch(/saved_urls/);   // counts only, never relation contents
    expect(db.calls.every(([fn]) => fn.startsWith('account_erase_'))).toBe(true);
  });

  it('replays the identical ledger operation after the acknowledgement is lost (never asks for N+2)', async () => {
    const db = fakeDb({ startStep: 'auth_erased' }), ledger = fakeLedger({ loseAckOnce: true });
    await expect(runAccountErase({ rpc: db.rpc, ledger, user: USER, sleep: async () => {} })).rejects.toThrow(/acknowledgement lost/);
    expect(db.row.step).toBe('auth_erased');
    const status = await runAccountErase({ rpc: db.rpc, ledger, user: USER, sleep: async () => {} });
    expect(status.step).toBe('completed');
    expect(ledger.advances).toEqual([[5, db.row.ledger_operation_id], [5, db.row.ledger_operation_id]]);
    expect(db.row.ledger_epoch).toBe(5);
  });

  it('replays the identical ledger operation when PA crashes before recording the epoch', async () => {
    const db = fakeDb({ startStep: 'auth_erased', failRecordOnce: true }), ledger = fakeLedger();
    await expect(runAccountErase({ rpc: db.rpc, ledger, user: USER, sleep: async () => {} })).rejects.toThrow(/connection lost/);
    const status = await runAccountErase({ rpc: db.rpc, ledger, user: USER, sleep: async () => {} });
    expect(status.step).toBe('completed');
    expect(new Set(ledger.advances.map(([e, op]) => `${e}/${op}`)).size).toBe(1);
  });

  it('stops for the operator when the user was enrolled in Brain', async () => {
    const db = fakeDb({ brain: 'enrolled' });
    const error = await runAccountErase({ rpc: db.rpc, ledger: fakeLedger(), user: USER, sleep: async () => {} }).catch(e => e);
    expect(error).toBeInstanceOf(AccountEraseStop);
    expect(error.code).toBe('BRAIN_ERASE_REQUIRED');
    expect(db.row.step).toBe('drained');
  });

  it('stops when the drain never finishes', async () => {
    const db = fakeDb({ drainWaits: 1000 });
    let now = 0; const realNow = Date.now; Date.now = () => now;
    try {
      const error = await runAccountErase({ rpc: db.rpc, ledger: fakeLedger(), user: USER, drainTimeoutMs: 10_000, sleep: async ms => { now += ms; } }).catch(e => e);
      expect(error.code).toBe('DRAIN_TIMEOUT');
    } finally { Date.now = realNow; }
  });

  it('keeps polling a long drain until the drain timeout, not a loop limit', async () => {
    const db = fakeDb({ drainWaits: 500 });
    db.rpc = (inner => async (fn, args) => {
      const r = await inner(fn, args);
      return r?.code === 'DRAIN_WAIT' ? { ...r, retry_after: 1 } : r;
    })(db.rpc);
    let now = 0; const realNow = Date.now; Date.now = () => now;
    try {
      const status = await runAccountErase({ rpc: db.rpc, ledger: fakeLedger(), user: USER, drainTimeoutMs: 30 * 60 * 1000, sleep: async ms => { now += ms; } });
      expect(status.step).toBe('completed');
      expect(now).toBe(500 * 1000);
    } finally { Date.now = realNow; }
  });

  it('refuses a malformed user and an unknown deletion', async () => {
    await expect(runAccountErase({ rpc: async () => ({}), ledger: fakeLedger(), user: 'nope' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const db = fakeDb();
    await expect(runAccountErase({ rpc: db.rpc, ledger: fakeLedger(), user: '99999999-2222-4333-8444-555555555555' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
