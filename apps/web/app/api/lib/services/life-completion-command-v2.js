// Server-role boundary: one RPC attempt, no reads, retries or legacy fallback.
import { getServiceSupabase } from '../knowledge/supabase.js';
import { completionUserId } from './life-completion-rollout.js';
import { validateCompletionV2Command, validateCompletionV2Receipt } from '../../../../lib/life/completion-v2-contract.js';

const ERRORS = {
  INVALID_COMMAND: [400, 'Invalid completion command.'],
  NOT_FOUND: [404, 'Not found.'],
  IDEMPOTENCY_CONFLICT: [409, 'Command identifier was already used for a different command.'],
  VERSION_CONFLICT: [409, 'Completion version has changed.'],
  LINK_OWNERSHIP_CONFLICT: [409, 'Completion links could not be applied.'],
  PREDECESSOR_UNKNOWN: [409, 'Predecessor command is not available.'],
  PREDECESSOR_MISMATCH: [409, 'Predecessor command does not match this source.'],
  TEMPORARILY_UNAVAILABLE: [503, 'Completion service is temporarily unavailable.'],
  INTERNAL_ERROR: [500, 'Completion command failed.'],
};
export class LifeCompletionV2Error extends Error {
  constructor(code) {
    code = Object.hasOwn(ERRORS, code) ? code : 'INTERNAL_ERROR';
    const [status, message] = ERRORS[code];
    super(message);
    this.name = 'LifeCompletionV2Error';
    this.code = code;
    this.status = status;
  }
}
const SQL_STATE = {
  INVALID_COMMAND: '22023', NOT_FOUND: 'P0002', IDEMPOTENCY_CONFLICT: 'P0001', VERSION_CONFLICT: 'P0001',
  LINK_OWNERSHIP_CONFLICT: 'P0001', PREDECESSOR_UNKNOWN: 'P0001', PREDECESSOR_MISMATCH: 'P0001',
  TEMPORARILY_UNAVAILABLE: '55000',
};
const RETRYABLE = ['40001', '40P01', '53300', '53400', '57014', '57P01', '57P02', '57P03',
  'PGRST000', 'PGRST001', 'PGRST002', 'PGRST202'];
const TRANSPORT = ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'];

function rpcError(error) {
  // Domain error names are trusted only alongside their exact SQLSTATE.
  if (typeof error?.message === 'string' && Object.hasOwn(SQL_STATE, error.message)
    && SQL_STATE[error.message] === error.code) return new LifeCompletionV2Error(error.message);
  // Availability codes never expose SQL text. postgrest-js can resolve (rather
  // than throw) fetch failures with a code-less, prefixed error message.
  if ((typeof error?.code === 'string' && /^08[0-9A-Z]{3}$/.test(error.code)) || RETRYABLE.includes(error?.code)
    || TRANSPORT.includes(error?.code) || TRANSPORT.includes(error?.cause?.code)
    || ['AbortError', 'FetchError'].includes(error?.name)
    || (error instanceof TypeError && /fetch|network/i.test(error.message))
    || (!error?.code && typeof error?.message === 'string' && /^(?:TypeError|FetchError|AbortError):/.test(error.message))) {
    return new LifeCompletionV2Error('TEMPORARILY_UNAVAILABLE');
  }
  return new LifeCompletionV2Error('INTERNAL_ERROR');
}

export async function completeLifeCommandV2(body, userId) {
  const principal = completionUserId(userId);
  if (!principal) throw new LifeCompletionV2Error('INVALID_COMMAND');
  let command;
  try { command = validateCompletionV2Command(body); } catch { throw new LifeCompletionV2Error('INVALID_COMMAND'); }
  let client;
  try {
    client = getServiceSupabase();
    if (!client || typeof client.rpc !== 'function') throw new Error();
  } catch { throw new LifeCompletionV2Error('TEMPORARILY_UNAVAILABLE'); }
  let result;
  try {
    result = await client.rpc('life_complete_command_v2', {
      p_user: principal, p_source: command.source, p_source_id: command.sourceId, p_done: command.done,
      p_event_uuid: command.eventUuid, p_expected_updated_at: command.expectedUpdatedAt,
      p_predecessor_uuid: command.predecessorUuid, p_apply_links: command.applyLinks,
    });
  } catch (error) { throw rpcError(error); }
  if (result?.error) throw rpcError(result.error);
  try { return validateCompletionV2Receipt(result?.data, command); }
  catch { throw new LifeCompletionV2Error('INTERNAL_ERROR'); }
}
