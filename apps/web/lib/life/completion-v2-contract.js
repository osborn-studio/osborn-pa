// Portable JSON contract: no server imports, configuration, I/O, or UUID generation.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUUID = value => typeof value === 'string' && value.length === 36 && UUID.test(value);
const sameUUID = (a, b) => isUUID(a) && isUUID(b) && a.toLowerCase() === b.toLowerCase();
const REQUEST_KEYS = ['source', 'sourceId', 'done', 'eventUuid', 'expectedUpdatedAt', 'predecessorUuid', 'applyLinks'];
const HEADER_KEYS = ['version', 'event_uuid', 'source', 'source_id', 'done', 'apply_links', 'goals', 'events',
  'predecessor_uuid', 'resolved_expected_updated_at'];
const EVENT_KEYS = ['id', 'done', 'status', 'updated_at', 'completion_event_uuid'];
const GOAL_KEYS = [...EVENT_KEYS, 'done_at', 'previous_work_status', 'reopened_from'];

/** Safe request (400) or receipt (500) failure; never incorporates input data. */
export class CompletionV2ContractError extends Error {
  constructor(code = 'INVALID_COMMAND') {
    const invalid = code === 'INVALID_COMMAND';
    super(invalid ? 'Invalid completion command.' : 'Completion command failed.');
    this.name = 'CompletionV2ContractError';
    this.code = invalid ? 'INVALID_COMMAND' : 'INTERNAL_ERROR';
    this.status = invalid ? 400 : 500;
  }
}

// Inspect descriptors before reading values: JSON objects must have only own,
// enumerable data properties. Reject symbols, accessors and custom prototypes.
function objectFields(value, allowed, required = allowed) {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const fields = {};
  for (const key of Reflect.ownKeys(descriptors)) {
    const property = descriptors[key];
    if (!allowed.includes(key) || !Object.hasOwn(property, 'value') || !property.enumerable) return null;
    fields[key] = property.value;
  }
  return required.every(key => Object.hasOwn(fields, key)) ? fields : null;
}

// Array.every skips holes and can invoke getters; accept only dense JSON arrays.
function arrayValues(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = descriptors.length.value;
  if (Reflect.ownKeys(descriptors).length !== length + 1) return null;
  const values = [];
  for (let i = 0; i < length; i++) {
    const property = descriptors[i];
    if (!property || !Object.hasOwn(property, 'value') || !property.enumerable) return null;
    values.push(property.value);
  }
  return values;
}

// PostgreSQL-compatible RFC3339 token: offset <16h, optional 1..6 digit fraction. Date handles only
// whole seconds; BigInt preserves the exact fraction and numeric timezone offset.
// setUTCFullYear avoids Date.UTC's special treatment of years 00..99.
function epochMicroseconds(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match || match[0] !== value) return null;
  const [, y, m, d, h, min, sec, fraction = '', sign, oh = '0', om = '0'] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || Number(h) > 23 || Number(min) > 59 || Number(sec) > 59 || Number(oh) > 15 || Number(om) > 59) return null;
  const whole = new Date(0);
  whole.setUTCFullYear(year, month - 1, day);
  whole.setUTCHours(Number(h), Number(min), Number(sec), 0);
  const offsetSeconds = (Number(oh) * 60 + Number(om)) * 60 * (sign === '-' ? -1 : 1);
  return BigInt(whole.getTime()) * 1000n - BigInt(offsetSeconds) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}

/** validateCompletionV2Command(body): normalized copy; both precondition keys
 * must be present and exactly one non-null. Preserves the timestamp verbatim. */
export function validateCompletionV2Command(body) {
  try {
    const fields = objectFields(body, REQUEST_KEYS, REQUEST_KEYS.filter(key => key !== 'applyLinks'));
    if (!fields || !['goal', 'event'].includes(fields.source) || !isUUID(fields.sourceId)
      || typeof fields.done !== 'boolean' || !isUUID(fields.eventUuid)
      || (Object.hasOwn(fields, 'applyLinks') && typeof fields.applyLinks !== 'boolean')) throw new Error();
    const { expectedUpdatedAt, predecessorUuid } = fields;
    if ((expectedUpdatedAt === null) === (predecessorUuid === null)
      || (expectedUpdatedAt !== null && epochMicroseconds(expectedUpdatedAt) === null)
      || (predecessorUuid !== null && (!isUUID(predecessorUuid) || sameUUID(predecessorUuid, fields.eventUuid)))) throw new Error();
    return { source: fields.source, sourceId: fields.sourceId.toLowerCase(), done: fields.done,
      eventUuid: fields.eventUuid.toLowerCase(), expectedUpdatedAt,
      predecessorUuid: predecessorUuid === null ? null : predecessorUuid.toLowerCase(), applyLinks: fields.applyLinks ?? true };
  } catch { throw new CompletionV2ContractError('INVALID_COMMAND'); }
}

function receiptRows(value, goal, command) {
  const rows = arrayValues(value);
  if (!rows) return null;
  const ids = new Set();
  const fields = [];
  for (const row of rows) {
    const item = objectFields(row, goal ? GOAL_KEYS : EVENT_KEYS);
    if (!item || !isUUID(item.id) || ids.has(item.id.toLowerCase()) || item.done !== command.done
      || typeof item.status !== 'string' || !sameUUID(item.completion_event_uuid, command.eventUuid)
      || epochMicroseconds(item.updated_at) === null) return null;
    if (goal) {
      // Preserve existing goal status vocabulary and nullable legacy evidence.
      if ((item.done_at !== null && epochMicroseconds(item.done_at) === null)
        || (item.previous_work_status !== null && typeof item.previous_work_status !== 'string')
        || (item.reopened_from !== null && typeof item.reopened_from !== 'string')) return null;
    } else if (item.status !== (command.done ? 'done' : 'scheduled')) return null;
    ids.add(item.id.toLowerCase());
    fields.push(item);
  }
  return fields;
}

/** validateCompletionV2Receipt(data, command): validates and returns data itself,
 * including frozen snapshots. Throws INTERNAL_ERROR for an invalid receipt.
 * Ownership and predecessor history remain RPC authority: this shape cannot
 * prove them. Only the source version must advance past the resolved token. */
export function validateCompletionV2Receipt(data, input) {
  try {
    const command = validateCompletionV2Command(input);
    const fields = objectFields(data, HEADER_KEYS);
    if (!fields || fields.version !== 2 || !sameUUID(fields.event_uuid, command.eventUuid)
      || fields.source !== command.source || !sameUUID(fields.source_id, command.sourceId)
      || fields.done !== command.done || fields.apply_links !== command.applyLinks
      || (command.predecessorUuid === null ? fields.predecessor_uuid !== null
        : !sameUUID(fields.predecessor_uuid, command.predecessorUuid))) throw new Error();
    const resolved = epochMicroseconds(fields.resolved_expected_updated_at);
    if (resolved === null || (command.expectedUpdatedAt !== null && resolved !== epochMicroseconds(command.expectedUpdatedAt))) throw new Error();
    const goals = receiptRows(fields.goals, true, command);
    const events = receiptRows(fields.events, false, command);
    if (!goals || !events) throw new Error();
    const sourceRows = command.source === 'goal' ? goals : events;
    const oppositeRows = command.source === 'goal' ? events : goals;
    const source = sourceRows.find(row => sameUUID(row.id, command.sourceId));
    if (!source || epochMicroseconds(source.updated_at) <= resolved
      || (!command.applyLinks && (sourceRows.length !== 1 || oppositeRows.length !== 0))) throw new Error();
    // All accepted fields are JSON primitives, validated objects or dense arrays;
    // no projection, timestamp rewriting, sorting, or current-state synthesis.
    return data;
  } catch { throw new CompletionV2ContractError('INTERNAL_ERROR'); }
}
