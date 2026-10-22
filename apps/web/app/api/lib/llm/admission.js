// Per-user spend admission for every paid model call (second-user design §3.5, I8). The shared
// clients (client.js `complete`, embed.js `callEmbeddings`) call `admitAttempt` before each
// provider attempt; the gate reserves an upper bound on the user's meter and returns the
// settlement handle for that attempt. Policy lives here, facts come from the client:
//   * no tenant            → SPEND_LIMIT_MISSING (I1: never an owner fallback)
//   * no safe upper bound  → SPEND_BOUND_UNAVAILABLE (missing price or output cap)
//   * limit reached        → SPEND_LIMIT; no limit row → SPEND_LIMIT_MISSING
//   * accounting down      → SPEND_UNAVAILABLE (fail closed: no reservation, no call)
// Refusals are LLMErrors of class 'config' (never fallback-eligible, never recorded as a provider
// attempt). Accounting never outlives the request: a reservation is bounded by the caller's signal
// and a short timeout (fail closed, SPEND_UNAVAILABLE), and settlement waits are bounded too — a
// slow settle is handed to the request lifecycle (Next `after`, like the usage recorder) so the
// serverless runtime keeps it alive after the response; its failure is logged, the call already happened.
// Tests replace the gate (__setSpendGateForTests) with a permissive double; production always
// uses the RPC-backed gate.
// 'next/server.js' (explicit extension) so plain-Node scripts can import this module; Next resolves it identically.
import { after } from 'next/server.js';
import { LLMError } from './errors.js';
import { reserveSpend, settleSpend, releaseSpend, upperBoundMicroCny, SpendError } from './spend.js';

// The Brain analysis meter (second-user Phase 3 §4): reserved per article inside brain_machine_access enqueue,
// settled from the usage Brain publishes. Its refusals are SPEND_LIMIT / SPEND_LIMIT_MISSING, passed to the Reader as they are.
export const BRAIN_ANALYSIS_METER = 'brain_analysis';
export const SPEND_REFUSAL_CODES = Object.freeze(['SPEND_LIMIT', 'SPEND_LIMIT_MISSING', 'SPEND_BOUND_UNAVAILABLE', 'SPEND_UNAVAILABLE']);
const STATUS = Object.freeze({ SPEND_LIMIT: 429, SPEND_LIMIT_MISSING: 403, SPEND_BOUND_UNAVAILABLE: 503, SPEND_UNAVAILABLE: 503 });
export const isSpendRefusal = error => !!error && SPEND_REFUSAL_CODES.includes(error.code);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ADMISSION_TIMEOUT_MS = 5000;   // reserve must answer within this (or the caller's budget)
export const SETTLEMENT_WAIT_MS = 3000;     // how long a call waits for its settle/release to land

export function spendRefusal(code, extra = {}) {
  return new LLMError(code, 'config', STATUS[code] || 503, { spend: true, ...extra });
}

// Upper bound on prompt tokens without a tokenizer: every byte-level BPE / byte-fallback token
// covers at least one UTF-8 byte, so bytes bound tokens from above; a small per-message allowance
// covers chat framing. Over-reservation is returned at settlement, under-reservation never happens:
// any content this cannot price (images, audio, unknown parts) yields null, and the call is refused.
function partText(part) {
  if (typeof part === 'string') return part;
  if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') return part.text;
  return null;
}
export function inputTokenUpperBound(messages) {
  if (!Array.isArray(messages)) return null;
  let bytes = 8;
  for (const m of messages) {
    let content = null;
    if (typeof m?.content === 'string') content = m.content;
    else if (Array.isArray(m?.content)) {
      const texts = m.content.map(partText);
      if (texts.some(t => t === null)) return null;
      content = texts.join('');
    }
    if (content === null) return null;
    bytes += Buffer.byteLength(content, 'utf8') + 8;
  }
  return bytes;
}

/** Bound for one provider attempt of the text client from the attempt's model config. */
export function attemptUpperBound(attempt, messages) {
  return upperBoundMicroCny({
    inputTokens: inputTokenUpperBound(messages), maxOutputTokens: attempt?.params?.max_tokens,
    priceInMicroPerMillion: attempt?.price?.input, priceOutMicroPerMillion: attempt?.price?.output,
  });
}

async function defaultDb() {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  return getServiceSupabase();
}

function rpcGate(loadDb = defaultDb) {
  return {
    async reserve({ userId, meter, bound, requestId, attemptNo }) {
      if (!UUID.test(userId || '')) throw spendRefusal('SPEND_LIMIT_MISSING', { reason: 'no_tenant' });
      if (bound === null || bound === undefined) throw spendRefusal('SPEND_BOUND_UNAVAILABLE');
      let db;
      try { db = await loadDb(); } catch { throw spendRefusal('SPEND_UNAVAILABLE'); }
      try {
        const r = await reserveSpend(db, { userId, meter, upperBoundMicroCny: bound, requestId, attemptNo });
        return { ...r, db };
      } catch (error) {
        if (error instanceof SpendError && (error.code === 'SPEND_LIMIT' || error.code === 'SPEND_LIMIT_MISSING')) {
          throw spendRefusal(error.code, { remaining: error.remaining ?? null });
        }
        throw spendRefusal('SPEND_UNAVAILABLE');
      }
    },
    settle: (db, reservationId, actual) => settleSpend(db, reservationId, actual),
    release: (db, reservationId) => releaseSpend(db, reservationId),
  };
}

let gate = rpcGate();
export function __setSpendGateForTests(g) { gate = g || rpcGate(); }
/** The production gate over an injected db loader (DB harnesses and unit tests of the policy). */
export function rpcSpendGate(loadDb) { return rpcGate(loadDb); }

function untilAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(v => { signal.removeEventListener('abort', onAbort); resolve(v); },
      e => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}
const settleWait = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });
// Keep a still-running settlement alive past the response: Next `after()` inside a request, plain
// background promise elsewhere (workers, scripts, tests).
function defaultKeepAlive(promise) { try { after(() => promise); } catch { /* not in a request: the promise already runs */ } }
let keepAlive = defaultKeepAlive;
export function __setSpendKeepAliveForTests(fn) { keepAlive = fn || defaultKeepAlive; }

/**
 * Reserve for one provider attempt. Resolves to a handle:
 *   settle(actualMicroCny) — success or billed failure with reported usage
 *   release()              — definite refusal that cannot have been billed (4xx auth/bad_request)
 *   keep()                 — unknown outcome (timeout, network, 5xx, no usage report): reservation stays
 * Rejects with a spend refusal LLMError (or LLM_ABORTED when `signal` fires first); the caller must
 * not contact the provider. `timeoutMs` bounds the reservation (default ADMISSION_TIMEOUT_MS); a
 * reservation that lands after the bound simply stays reserved until reconciliation.
 */
export async function admitAttempt({ userId, meter, bound, requestId, attemptNo, signal, timeoutMs = ADMISSION_TIMEOUT_MS, settlementWaitMs = SETTLEMENT_WAIT_MS }) {
  // Cancelled before anything was reserved: no reservation is started at all.
  if (signal?.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499);
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, ADMISSION_TIMEOUT_MS)));
  const guard = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const reservation = Promise.resolve().then(() => gate.reserve({ userId, meter, bound, requestId, attemptNo }));
  reservation.catch(() => {});   // when the guard wins, a late rejection is never unhandled
  let r;
  try { r = await untilAbort(reservation, guard); }
  catch (error) {
    if (signal?.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499);
    if (timeout.aborted) throw spendRefusal('SPEND_UNAVAILABLE', { reason: 'timeout' });
    throw error;
  }
  const id = r?.reservationId ?? null;
  let closed = false;
  const once = (fn, what) => {
    if (closed) return Promise.resolve(); closed = true;
    if (!id) return Promise.resolve();
    let done = false;
    const run = (async () => { try { await fn(); } catch { console.error(`[llm.spend] ${what} failed`); } finally { done = true; } })();
    return Promise.race([run, settleWait(settlementWaitMs)]).then(() => { if (!done) keepAlive(run); });
  };
  return {
    reservationId: id, remaining: r?.remaining ?? null,
    settle: actual => once(() => gate.settle(r.db, id, actual), 'settle'),
    release: () => once(() => gate.release(r.db, id), 'release'),
    keep: () => { closed = true; },
  };
}
