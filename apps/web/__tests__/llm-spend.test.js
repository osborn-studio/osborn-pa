import { describe, it, expect, vi } from 'vitest';
import {
  SPEND_METERS, SpendError, upperBoundMicroCny, reserveSpend, settleSpend, releaseSpend, spendStatus,
} from '../app/api/lib/llm/spend.js';

const CNY = 1_000_000;
const uuid = '7d5a0a8e-5f3e-4a62-9f0a-1b2c3d4e5f60';
const req = 'c0ffee00-0000-4000-8000-000000000001';
const db = (data, error = null) => ({ rpc: vi.fn(async () => ({ data, error })) });
const codeOf = p => p.then(() => null, e => e);

describe('upperBoundMicroCny', () => {
  it('is input tokens × input price plus max output tokens × output price, rounded up', () => {
    expect(upperBoundMicroCny({ inputTokens: 2_000_000, maxOutputTokens: 8_000_000, priceInMicroPerMillion: CNY, priceOutMicroPerMillion: 500_000 })).toBe(6 * CNY);
    // 1 token at 1 micro per million is a fraction of a micro-CNY: the bound rounds up, never to 0.
    expect(upperBoundMicroCny({ inputTokens: 1, maxOutputTokens: 0, priceInMicroPerMillion: 1, priceOutMicroPerMillion: 1 })).toBe(1);
    expect(upperBoundMicroCny({ inputTokens: 0, maxOutputTokens: 0, priceInMicroPerMillion: 1, priceOutMicroPerMillion: 1 })).toBe(0);
    expect(upperBoundMicroCny({ inputTokens: 1_500, maxOutputTokens: 6_000, priceInMicroPerMillion: 2 * CNY, priceOutMicroPerMillion: 8 * CNY })).toBe(51_000);
  });
  it('returns null whenever any input is missing or not a finite non-negative number', () => {
    const full = { inputTokens: 10, maxOutputTokens: 10, priceInMicroPerMillion: 1, priceOutMicroPerMillion: 1 };
    for (const key of Object.keys(full)) {
      expect(upperBoundMicroCny({ ...full, [key]: null })).toBeNull();
      expect(upperBoundMicroCny({ ...full, [key]: undefined })).toBeNull();
      expect(upperBoundMicroCny({ ...full, [key]: NaN })).toBeNull();
      expect(upperBoundMicroCny({ ...full, [key]: -1 })).toBeNull();
      expect(upperBoundMicroCny({ ...full, [key]: '10' })).toBeNull();
      expect(upperBoundMicroCny({ ...full, [key]: Infinity })).toBeNull();
    }
    expect(upperBoundMicroCny()).toBeNull();
    expect(upperBoundMicroCny({})).toBeNull();
  });
});

describe('reserveSpend', () => {
  const input = { userId: uuid, meter: 'llm_text', upperBoundMicroCny: 3 * CNY, requestId: req, attemptNo: 2 };
  it('calls spend_reserve with the exact parameter names and returns the reservation', async () => {
    const d = db({ ok: true, reservation_id: 'r1', remaining: 7 * CNY, state: 'reserved', replayed: false });
    await expect(reserveSpend(d, input)).resolves.toEqual({ reservationId: 'r1', remaining: 7 * CNY, state: 'reserved', replayed: false });
    expect(d.rpc).toHaveBeenCalledWith('spend_reserve', {
      p_user: uuid, p_meter: 'llm_text', p_upper_bound_micro_cny: 3 * CNY, p_request_id: req, p_attempt_no: 2,
    });
  });
  it('maps SPEND_LIMIT to a 429 SpendError carrying remaining, SPEND_LIMIT_MISSING to 403', async () => {
    let e = await codeOf(reserveSpend(db({ ok: false, code: 'SPEND_LIMIT', remaining: 5 }), input));
    expect(e).toBeInstanceOf(SpendError); expect([e.code, e.status, e.remaining]).toEqual(['SPEND_LIMIT', 429, 5]);
    e = await codeOf(reserveSpend(db({ ok: false, code: 'SPEND_LIMIT_MISSING' }), input));
    expect([e.code, e.status]).toEqual(['SPEND_LIMIT_MISSING', 403]);
    e = await codeOf(reserveSpend(db({ ok: false, code: 'SPEND_REQUEST_CONFLICT' }), input));
    expect([e.code, e.status]).toEqual(['SPEND_REQUEST_CONFLICT', 409]);
  });
  it('maps transport errors, thrown rpc, and malformed replies to SPEND_UNAVAILABLE without leaking the message', async () => {
    let e = await codeOf(reserveSpend(db(null, { message: 'connection refused to db.internal' }), input));
    expect([e.code, e.status]).toEqual(['SPEND_UNAVAILABLE', 503]); expect(e.message).not.toMatch(/internal/);
    e = await codeOf(reserveSpend({ rpc: vi.fn(async () => { throw new Error('socket hang up'); }) }, input));
    expect(e.code).toBe('SPEND_UNAVAILABLE');
    e = await codeOf(reserveSpend(db(null), input)); expect(e.code).toBe('SPEND_UNAVAILABLE');
    e = await codeOf(reserveSpend(db('weird'), input)); expect(e.code).toBe('SPEND_UNAVAILABLE');
    e = await codeOf(reserveSpend(db({ ok: false, code: 'SOMETHING_ELSE' }), input)); expect(e.code).toBe('SPEND_UNAVAILABLE');
    e = await codeOf(reserveSpend(db({ ok: true }), input)); expect(e.code).toBe('SPEND_UNAVAILABLE');
  });
  it('refuses to call the database with an unsafe bound or malformed identifiers', async () => {
    const d = db({ ok: true, reservation_id: 'r1', remaining: 1 });
    for (const bad of [
      { upperBoundMicroCny: null }, { upperBoundMicroCny: -1 }, { upperBoundMicroCny: 1.5 }, { upperBoundMicroCny: NaN },
      { meter: 'gpu' }, { userId: null }, { userId: 'owner' }, { requestId: 'r' }, { attemptNo: 0 }, { attemptNo: 1.5 }, { attemptNo: undefined },
    ]) {
      const e = await codeOf(reserveSpend(d, { ...input, ...bad }));
      expect(e, JSON.stringify(bad)).toBeInstanceOf(SpendError);
      expect(e.code, JSON.stringify(bad)).toBe('SPEND_INVALID_INPUT');
    }
    expect(d.rpc).not.toHaveBeenCalled();
    expect(SPEND_METERS).toEqual(['llm_text', 'embedding', 'brain_analysis']);
  });
});

describe('settleSpend / releaseSpend / spendStatus', () => {
  it('settle passes the reservation and actual, returns the state, and surfaces conflicts as 409', async () => {
    const d = db({ ok: true, reservation_id: uuid, state: 'overrun', reserved_micro_cny: 1, settled_micro_cny: 2, replayed: false });
    await expect(settleSpend(d, uuid, 2)).resolves.toEqual({ reservationId: uuid, state: 'overrun', reservedMicroCny: 1, settledMicroCny: 2, replayed: false });
    expect(d.rpc).toHaveBeenCalledWith('spend_settle', { p_reservation: uuid, p_actual_micro_cny: 2 });
    const e = await codeOf(settleSpend(db({ ok: false, code: 'SPEND_SETTLE_CONFLICT', state: 'settled', settled_micro_cny: 3 }), uuid, 2));
    expect([e.code, e.status]).toEqual(['SPEND_SETTLE_CONFLICT', 409]);
    expect((await codeOf(settleSpend(db({ ok: false, code: 'NOT_FOUND' }), uuid, 2))).code).toBe('NOT_FOUND');
    expect((await codeOf(settleSpend(d, uuid, -1))).code).toBe('SPEND_INVALID_INPUT');
    expect((await codeOf(settleSpend(d, 'nope', 1))).code).toBe('SPEND_INVALID_INPUT');
    expect((await codeOf(settleSpend(db(null, { message: 'x' }), uuid, 1))).code).toBe('SPEND_UNAVAILABLE');
  });
  it('release passes the reservation and is a no-op on repeat', async () => {
    const d = db({ ok: true, reservation_id: uuid, state: 'released', replayed: true });
    await expect(releaseSpend(d, uuid)).resolves.toEqual({ reservationId: uuid, state: 'released', replayed: true });
    expect(d.rpc).toHaveBeenCalledWith('spend_release', { p_reservation: uuid });
    expect((await codeOf(releaseSpend(db({ ok: false, code: 'SPEND_RELEASE_CONFLICT', state: 'settled' }), uuid))).status).toBe(409);
    expect((await codeOf(releaseSpend(d, undefined))).code).toBe('SPEND_INVALID_INPUT');
  });
  it('status returns the window figures and SPEND_LIMIT_MISSING when there is no limit row', async () => {
    const row = { ok: true, meter: 'embedding', window: 'day', window_start: '2026-10-10', limit: 10, used: 3, reserved: 2, remaining: 5 };
    const d = db(row);
    await expect(spendStatus(d, uuid, 'embedding')).resolves.toEqual({ meter: 'embedding', window: 'day', windowStart: '2026-10-10', limit: 10, used: 3, reserved: 2, remaining: 5 });
    expect(d.rpc).toHaveBeenCalledWith('spend_status', { p_user: uuid, p_meter: 'embedding' });
    const e = await codeOf(spendStatus(db({ ok: false, code: 'SPEND_LIMIT_MISSING' }), uuid, 'embedding'));
    expect([e.code, e.status]).toEqual(['SPEND_LIMIT_MISSING', 403]);
    expect((await codeOf(spendStatus(d, uuid, 'gpu'))).code).toBe('SPEND_INVALID_INPUT');
  });
});
