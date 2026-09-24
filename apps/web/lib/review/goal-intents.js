// Deliberately isolated from global app-state protocols. Never garbage-collect
// uncertain evidence. A committed transaction, not request success, permits send.
export const GOAL_INTENT_DB = 'pa-review-goal-intents-v1';
export const canArchiveGoalFailure = code => ['GOAL_SOURCE_STALE', 'GOAL_QUOTE_MISMATCH'].includes(code);
export const sameGoalPayload = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function createGoalIntentStore({ indexedDB = globalThis.indexedDB, origin = globalThis.location?.origin } = {}) {
  const key = (userId, reviewId) => {
    if (!origin || !userId || !reviewId) throw new Error('INVALID_INTENT_SCOPE');
    return [origin, userId, reviewId];
  };
  async function transaction(mode, run) {
    if (!indexedDB) throw new Error('INTENT_STORAGE_UNAVAILABLE');
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(GOAL_INTENT_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('intents', { keyPath: 'key' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('INTENT_STORAGE_UNAVAILABLE'));
      request.onblocked = () => reject(new Error('INTENT_STORAGE_BLOCKED'));
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('intents', mode, { durability: 'strict' });
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onabort = tx.onerror = () => reject(new Error('INTENT_STORAGE_FAILED'));
        run(tx.objectStore('intents'), value => { result = value; });
      });
    } finally { db.close(); }
  }
  return {
    async get(userId, reviewId) {
      return transaction('readonly', (store, done) => {
        const request = store.get(key(userId, reviewId));
        request.onsuccess = () => done(request.result);
      });
    },
    async beginAttempt(userId, record) {
      return transaction('readwrite', (store, done) => {
        const request = store.get(key(userId, record.payload.review_id));
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.state !== 'pending' || !sameGoalPayload(current.payload, record.payload)) { done(current); return; }
          // A later uncertain attempt must not inherit an earlier safe failure.
          const next = { ...current, failure: null };
          store.put(next); done(next);
        };
      });
    },
    async list(userId) {
      key(userId, 'scope');
      return transaction('readonly', (store, done) => {
        const request = store.getAll();
        request.onsuccess = () => done(request.result.filter(row => row.key[0] === origin && row.key[1] === userId));
      });
    },
    async reserve(userId, payload, source, archivedIntentUuid = null) {
      const record = { key: key(userId, payload.review_id), payload: JSON.parse(JSON.stringify(payload)), source,
        state: 'pending', createdAt: new Date().toISOString() };
      return transaction('readwrite', (store, done) => {
        const request = store.get(record.key);
        request.onsuccess = () => {
          const current = request.result;
          if (current) {
            if (current.state !== 'archived' || current.payload.intent_uuid !== archivedIntentUuid) {
              done({ record: current, added: false }); return;
            }
            const { history = [], ...archived } = current;
            record.history = [...history, archived];
            store.put(record); // Replacement and permanent evidence retention are atomic.
          } else if (archivedIntentUuid) { store.transaction.abort(); return; }
          else store.add(record); // Same-review tabs serialize in this transaction.
          done({ record, added: true });
        };
      });
    },
    async recordFailure(userId, record, code) {
      return transaction('readwrite', (store, done) => {
        const request = store.get(key(userId, record.payload.review_id));
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.state !== 'pending' || !sameGoalPayload(current.payload, record.payload)) { store.transaction.abort(); return; }
          const next = { ...current, failure: { code, at: new Date().toISOString() } };
          store.put(next); done(next);
        };
      });
    },
    async archive(userId, record) {
      return transaction('readwrite', (store, done) => {
        const request = store.get(key(userId, record.payload.review_id));
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.state !== 'pending' || !sameGoalPayload(current.payload, record.payload) ||
              !canArchiveGoalFailure(current.failure?.code)) { store.transaction.abort(); return; }
          const next = { ...current, state: 'archived', archivedAt: new Date().toISOString() };
          store.put(next); done(next);
        };
      });
    },
    async acknowledge(userId, record, receipt) {
      return transaction('readwrite', (store, done) => {
        const request = store.get(key(userId, record.payload.review_id));
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.state !== 'pending' || !sameGoalPayload(current.payload, record.payload)) { store.transaction.abort(); return; }
          const next = { ...current, state: 'confirmed', receipt, confirmedAt: new Date().toISOString() };
          store.put(next); done(next); // Retain both frozen evidence and receipt.
        };
      });
    },
  };
}

export async function postGoalCommand(payload, signal) {
  // A stalled connection becomes an explicit uncertain result, never an auto retry.
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 30000);
  try {
    const response = await fetch('/api/knowledge-goal', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await response.json();
    if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'GOAL_COMMAND_UNAVAILABLE');
    return body;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
}
export function validateGoalReceipt(body, record, userId) {
  if (body?.ok !== true || body.intent_uuid !== record.payload.intent_uuid || !body.goal?.id ||
      body.link?.user_id !== userId || body.link?.knowledge_id !== record.payload.knowledge_id ||
      body.link?.target_type !== 'goal' || String(body.link?.target_id) !== String(body.goal.id) ||
      body.link?.decision_snapshot?.intent_uuid !== record.payload.intent_uuid) throw new Error('RESPONSE_IDENTITY_MISMATCH');
  return body;
}
export function goalFailure(error) {
  const code = error?.message;
  if (canArchiveGoalFailure(code)) return `无法确认（${code}）。原始确认记录保留。可明确归档此记录，再自行准备并确认新目标；不会自动重试或替换来源。`;
  if (['GOAL_SOURCE_STALE', 'GOAL_SOURCE_REQUIRED', 'GOAL_NOT_FOUND', 'GOAL_MAPPING_CONFLICT', 'GOAL_REVIEW_RESOLVED', 'IDEMPOTENCY_CONFLICT', 'GOAL_QUOTE_MISMATCH'].includes(code))
    return `无法确认（${code}）。来源或复盘已变化，请检查目标；原始确认记录保留，不会自动更换来源或创建新意图。来源移除后暂不能查询最终回执。`;
  return '确认结果尚不确定：网络、权限或存储未完成。原始记录保留，请检查目标，或手动使用同一记录重试。';
}
