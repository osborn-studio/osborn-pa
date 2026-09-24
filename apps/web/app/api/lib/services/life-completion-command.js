// Service-role RPC boundary. No legacy writes, current-state reads, or retries.
import { getServiceSupabase as getSupabaseClient } from '../knowledge/supabase.js';
import { completionUserId } from './life-completion-rollout.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUUID = value => typeof value === 'string' && UUID.test(value);
const plainObject = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const sameUUID = (a, b) => isUUID(a) && isUUID(b) && a.toLowerCase() === b.toLowerCase();
const onlyKeys = (value, keys) => plainObject(value) && Object.keys(value).every(key => keys.includes(key));
const nullableText = value => value === null || typeof value === 'string';

// Validate calendar components without normalizing the optimistic-lock token.
// PostgreSQL stores microseconds: reject extra precision rather than rounding it.
function timestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, y, m, d, h, min, sec, , oh = '0', om = '0'] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && Number(h) < 24 && Number(min) < 60 && Number(sec) < 60 && Number(oh) < 16 && Number(om) < 60;
}

const ERRORS = {
  INVALID_COMMAND: [400, 'Invalid completion command.'],
  NOT_FOUND: [404, 'Not found.'],
  IDEMPOTENCY_CONFLICT: [409, 'Command identifier was already used for a different command.'],
  VERSION_CONFLICT: [409, 'Completion version has changed.'],
  LINK_OWNERSHIP_CONFLICT: [409, 'Completion links could not be applied.'],
  TEMPORARILY_UNAVAILABLE: [503, 'Completion service is temporarily unavailable.'],
  INTERNAL_ERROR: [500, 'Completion command failed.'],
};
export class LifeCompletionError extends Error {
  constructor(code) {
    code = Object.hasOwn(ERRORS, code) ? code : 'INTERNAL_ERROR';
    const [status, message] = ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function validateCompletionCommand(body) {
  if (!onlyKeys(body, ['source', 'sourceId', 'done', 'eventUuid', 'expectedUpdatedAt', 'applyLinks'])
    || !['goal', 'event'].includes(body.source) || !isUUID(body.sourceId)
    || typeof body.done !== 'boolean' || !isUUID(body.eventUuid)
    || ('applyLinks' in body && typeof body.applyLinks !== 'boolean')
    || ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== null && !timestamp(body.expectedUpdatedAt))) {
    throw new LifeCompletionError('INVALID_COMMAND');
  }
  return { source: body.source, sourceId: body.sourceId, done: body.done, eventUuid: body.eventUuid,
    expectedUpdatedAt: body.expectedUpdatedAt ?? null, applyLinks: body.applyLinks ?? true };
}

function rpcError(error) {
  // postgrest-js resolves fetch/abort failures as code-less error objects.
  if (!error?.code && /^(?:TypeError|FetchError|AbortError):/.test(error?.message || '')) {
    return new LifeCompletionError('TEMPORARILY_UNAVAILABLE');
  }
  const sqlState = { INVALID_COMMAND: '22023', NOT_FOUND: 'P0002', IDEMPOTENCY_CONFLICT: 'P0001',
    VERSION_CONFLICT: 'P0001', LINK_OWNERSHIP_CONFLICT: 'P0001' };
  if (Object.hasOwn(sqlState, error?.message) && sqlState[error.message] === error.code) {
    return new LifeCompletionError(error.message);
  }
  if (['22P02', '22007', '22008', '22023'].includes(error?.code)) return new LifeCompletionError('INVALID_COMMAND');
  if (/^08[0-9A-Z]{3}$/.test(error?.code) || ['40001', '40P01', '53300', '53400', '57014', '57P01', '57P02',
    '57P03', 'PGRST000', 'PGRST001', 'PGRST002', 'PGRST202'].includes(error?.code)
    || error?.name === 'AbortError') return new LifeCompletionError('TEMPORARILY_UNAVAILABLE');
  return new LifeCompletionError('INTERNAL_ERROR');
}

function validateReceipt(data, command) {
  const headerKeys = ['version', 'event_uuid', 'source', 'source_id', 'done', 'apply_links', 'goals', 'events'];
  const rowKeys = ['id', 'done', 'status', 'updated_at', 'completion_event_uuid'];
  // Reject unexpected fields instead of projecting/rebuilding a saved snapshot.
  // Ownership of linked IDs is enforced by the reviewed RPC (including replays).
  const validRow = (row, goal) => onlyKeys(row, goal ? [...rowKeys, 'done_at', 'previous_work_status', 'reopened_from'] : rowKeys)
    && isUUID(row.id) && row.done === command.done && typeof row.status === 'string'
    && timestamp(row.updated_at) && sameUUID(row.completion_event_uuid, command.eventUuid)
    && (!goal || ((row.done_at === null || timestamp(row.done_at))
      && nullableText(row.previous_work_status) && nullableText(row.reopened_from)));
  if (!onlyKeys(data, headerKeys) || data.version !== 1 || !sameUUID(data.event_uuid, command.eventUuid)
    || data.source !== command.source || !sameUUID(data.source_id, command.sourceId)
    || data.done !== command.done || data.apply_links !== command.applyLinks
    || !Array.isArray(data.goals) || !Array.isArray(data.events)
    || !data.goals.every(row => validRow(row, true)) || !data.events.every(row => validRow(row, false))
    || !data[command.source === 'goal' ? 'goals' : 'events'].some(row => sameUUID(row.id, command.sourceId))) {
    throw new LifeCompletionError('INTERNAL_ERROR');
  }
  // Explicitly check serializability before returning the original receipt.
  try { JSON.stringify(data); } catch { throw new LifeCompletionError('INTERNAL_ERROR'); }
  return data;
}

export async function completeLifeCommand(body, userId) {
  if (!completionUserId(userId)) throw new LifeCompletionError('INVALID_COMMAND');
  const command = validateCompletionCommand(body);
  let client;
  try { client = getSupabaseClient(); } catch { throw new LifeCompletionError('TEMPORARILY_UNAVAILABLE'); }
  let result;
  try {
    result = await client.rpc('life_complete_command', {
      p_user: userId, p_source: command.source, p_source_id: command.sourceId, p_done: command.done,
      p_event_uuid: command.eventUuid, p_expected_updated_at: command.expectedUpdatedAt, p_apply_links: command.applyLinks,
    });
  } catch (error) { throw rpcError(error); }
  if (result?.error) throw rpcError(result.error);
  return validateReceipt(result?.data, command);
}
