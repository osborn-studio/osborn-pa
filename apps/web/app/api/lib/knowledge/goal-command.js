import { normalizeGoalCreatePayload, rowToWireFormat } from '../services/canonical-goals.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const fail = (code = 'INVALID_GOAL_COMMAND', status = 400) => { throw Object.assign(new Error(code), { status }); };
const fields = ['text', 'column', 'clientColumnIntent', 'status', 'source', 'note', 'targetDate', 'dueAt', 'timezone',
  'rolloverPolicy', 'priorityScore', 'priorityReason', 'pinnedPriority', 'parentGoalId', 'scheduledAt', 'startAt', 'endAt'];


// Bound headers AND body time before any database lock is requested.
async function readGoalJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') fail();
  const reader = request.body?.getReader();
  if (!reader) fail();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(Object.assign(new Error('INVALID_GOAL_COMMAND'), { status: 408 }));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), cancelled]);
      if (done) break;
      size += value.byteLength;
      if (size > 32768) fail('INVALID_GOAL_COMMAND', 413);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { signal.removeEventListener('abort', abort); reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function parseGoalCommand(body) {
  const confirming = body?.operation === 'confirm';
  if (!only(body, ['operation', 'knowledge_id', 'review_id', 'intent_uuid', 'confirmed', 'pin', 'goal', 'selected_quote']) ||
      !['preflight', 'confirm'].includes(body.operation) || !UUID.test(body.knowledge_id) || !UUID.test(body.review_id)) fail();
  if (!confirming) {
    if (!only(body, ['operation', 'knowledge_id', 'review_id'])) fail();
    return body;
  }
  if (!UUID.test(body.intent_uuid) || body.confirmed !== true || !only(body.goal, fields) ||
      !only(body.pin, ['item_id', 'revision_id', 'body_hash', 'capture_epoch', 'review_hash']) ||
      !UUID.test(body.pin.item_id) || !UUID.test(body.pin.revision_id) ||
      !/^[a-f0-9]{64}$/.test(body.pin.body_hash) || !/^[a-f0-9]{64}$/.test(body.pin.review_hash) ||
      typeof body.pin.capture_epoch !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(body.pin.capture_epoch)) fail();
  const goal = body.goal;
  for (const value of [...Object.values(goal), body.selected_quote]) {
    if (typeof value === 'string' && (value.includes('\0') || !value.isWellFormed())) fail();
  }
  if (typeof goal.text !== 'string' || !goal.text.trim() || goal.text.length > 500 ||
      (goal.source !== undefined && goal.source !== 'knowledge')) fail();
  for (const key of fields.filter(key => !['priorityScore', 'pinnedPriority'].includes(key))) {
    if (goal[key] !== undefined && goal[key] !== null && typeof goal[key] !== 'string') fail();
  }
  for (const [key, max] of [['note', 8000], ['priorityReason', 2000], ['timezone', 100]]) {
    if (goal[key]?.length > max) fail();
  }
  if (goal.rolloverPolicy !== undefined && !['automatic', 'manual', 'pinned'].includes(goal.rolloverPolicy)) fail();
  if (goal.pinnedPriority !== undefined && typeof goal.pinnedPriority !== 'boolean') fail();
  if (goal.priorityScore !== undefined && (typeof goal.priorityScore !== 'number' || !Number.isFinite(goal.priorityScore))) fail();
  if (goal.parentGoalId && !UUID.test(goal.parentGoalId)) fail();
  if (goal.targetDate && (!/^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate) ||
      !Number.isFinite(Date.parse(goal.targetDate)) || new Date(goal.targetDate).toISOString().slice(0, 10) !== goal.targetDate)) fail();
  for (const key of ['dueAt', 'scheduledAt', 'startAt', 'endAt']) {
    if (goal[key] && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(goal[key]) || !Number.isFinite(Date.parse(goal[key])))) fail();
  }
  if (body.selected_quote !== undefined && (typeof body.selected_quote !== 'string' || !body.selected_quote.length || body.selected_quote.length > 4096)) fail();
  let normalized;
  try { normalized = normalizeGoalCreatePayload({ ...goal, source: 'knowledge' }); } catch { fail(); }
  return { ...body, goal: normalized };
}

const errors = {
  INVALID_GOAL_COMMAND: 400, GOAL_NOT_FOUND: 404, GOAL_COMMAND_DISABLED: 403,
  GOAL_SOURCE_REQUIRED: 409, GOAL_MAPPING_CONFLICT: 409, GOAL_SOURCE_STALE: 409,
  GOAL_QUOTE_MISMATCH: 409, GOAL_REVIEW_RESOLVED: 409, IDEMPOTENCY_CONFLICT: 409,
};
const response = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// Session auth only. No owner/public-token fallback and no non-atomic fallback.
export function createGoalCommandHandler({ resolveUser, getSupabase, env = process.env }) {
  return async request => {
    try {
      const principal = await resolveUser(request, { integrationToken: null });
      if (!principal?.userId || principal.source !== 'session') return response({ error: 'UNAUTHORIZED' }, 401);
      if (env.KNOWLEDGE_GOAL_COMMAND !== 'owner' || !UUID.test(env.OWNER_USER_ID || '') || principal.userId !== env.OWNER_USER_ID) {
        return response({ error: 'GOAL_COMMAND_DISABLED' }, 403);
      }
      if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') return response({ error: 'GOAL_ORIGIN_REJECTED' }, 403);
      let command;
      try { command = parseGoalCommand(await readGoalJson(request)); }
      catch (error) { return response({ error: 'INVALID_GOAL_COMMAND' }, [408, 413].includes(error.status) ? error.status : 400); }
      const confirming = command.operation === 'confirm';
      const params = { p_user: principal.userId, p_saved: command.knowledge_id, p_review: command.review_id };
      if (confirming) {
        params.p_intent = command.intent_uuid;
        params.p_payload = { confirmed: true, pin: command.pin, goal: command.goal,
          ...(command.selected_quote === undefined ? {} : { selected_quote: command.selected_quote }) };
      }
      const { data, error } = await getSupabase().rpc(confirming ? 'knowledge_goal_confirm' : 'knowledge_goal_preflight', params);
      if (error) {
        if (errors[error.message]) return response({ error: error.message }, errors[error.message]);
        if (['22007', '22008', '22P02', '22003'].includes(error.code)) return response({ error: 'INVALID_GOAL_COMMAND' }, 400);
        return response({ error: 'GOAL_COMMAND_UNAVAILABLE' }, 503);
      }
      if (!data || (confirming && (!data.ok || !data.goal || !data.link)) || (!confirming && !data.pin)) {
        return response({ error: 'GOAL_COMMAND_UNAVAILABLE' }, 503);
      }
      return response(confirming ? { ...data, goal: rowToWireFormat(data.goal) } : data);
    } catch {
      // No request, source, SQL details or private database errors in logs/responses.
      return response({ error: 'GOAL_COMMAND_UNAVAILABLE' }, 503);
    }
  };
}
