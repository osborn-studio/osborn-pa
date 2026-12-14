// Only the MCP route opts into this transport. Scope, feature, schema and tool checks run
// first in invokeTool. The database meters the requested operation before it touches user data.
import { GatewayError, fromRpcError } from './errors.js';
import { RATE_LIMITS } from './rate-limit.js';

const operations = new Map([
  ['pa.goals.list', 'goals'], ['pa.priorities.today', 'goals'], ['pa.schedule.list', 'schedule'],
  ['pa.knowledge.search', 'search'], ['pa.knowledge.save', 'capture_epoch'],
  ['pa.goals.create', 'agent_goal_create'], ['pa.goals.update', 'agent_goal_update'],
  ['pa.goals.complete', 'agent_goal_complete'], ['pa.schedule.place', 'agent_goal_place'],
  ['pa.schedule.move', 'agent_event_move'],
]);

const unavailable = () => new GatewayError('TEMPORARILY_UNAVAILABLE', 'metered operation unavailable');

/** Bind the operation to the registry entry, never to a client argument. Unknown tools keep standalone metering. */
export function bindMeteredCall(db, principal, tool, now) {
  const op = operations.get(tool.name);
  if (!op) return null;
  const rate = tool.write ? 'write' : 'read';
  const classes = op === 'search' ? ['read', 'search_day'] : [rate];
  if (classes.join() !== tool.rateClasses.join()) throw unavailable();
  return async (args, writeRpc) => {
    if (writeRpc && writeRpc !== op) throw unavailable();
    const { data, error } = await db.rpc('agent_metered_call', {
      p_user: principal.userId, p_token: principal.tokenId, p_op: op, p_args: args, p_at: now.toISOString(),
      p_limit: RATE_LIMITS[rate].limit, p_search_limit: RATE_LIMITS.search_day.limit,
    }) ?? {};
    if (error || !data) throw unavailable();
    if (data.ok === false && data.code === 'RATE_LIMITED' && Number.isInteger(data.retry_after_s) && data.retry_after_s > 0) {
      throw new GatewayError('RATE_LIMITED', 'rate limit exceeded', { retry_after_s: Math.min(data.retry_after_s, 86_400) });
    }
    if (data.ok === false && data.sqlstate && writeRpc) throw fromRpcError({ code: data.sqlstate, message: data.reason });
    if (data.ok !== true || data.result == null) throw unavailable();
    if (!tool.write && !Array.isArray(data.result)) throw unavailable();
    if (op === 'capture_epoch' && (!Number.isSafeInteger(data.result) || data.result < 0)) throw unavailable();
    return data.result;
  };
}
