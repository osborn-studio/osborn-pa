// app/api/lib/agent-gateway/invoke.js
// invokeTool: the single execution path behind both transports (MCP /api/mcp and REST /api/agent/v1/*; spec §4.4).
// Order, and nothing reads user data before step 4 succeeds:
//   1 tool exists -> 2 token scope -> 3 owner feature grant -> 4 input validation -> 5 rate limit -> 6 handler -> 7 projection
// then the call is audited asynchronously (agent_call_observe via after()); the audit can never change or delay the answer.
import { createHash } from 'node:crypto';
import { getTool } from './registry.js';
import { resolveDeps } from './deps.js';
import { GatewayError, failure } from './errors.js';
import { bindMeteredCall } from './metered.js';
import { takeRate } from './rate-limit.js';
import { validateInput } from './validate.js';

/** Deterministic JSON: sorted keys, no undefined. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of the canonicalised caller input (the tool plus every argument except the idempotency key). */
export function requestHash(tool, args) {
  const { idempotency_key: _key, ...rest } = args;
  const input = typeof tool.hashInput === 'function' ? tool.hashInput(args) : rest;
  return createHash('sha256').update(canonicalJson({ tool: tool.name, input }), 'utf8').digest('hex');
}

function usablePrincipal(principal, now) {
  return Boolean(principal && typeof principal.userId === 'string' && typeof principal.tokenId === 'string'
    && Array.isArray(principal.scopes) && principal.ok !== false
    && (principal.expiresAt === undefined || Date.parse(principal.expiresAt) > now.getTime()));
}

function audit(deps, principal, tool, outcomeOk, code, startedMs) {
  try {
    const duration = Math.max(0, Math.round(deps.nowMs() - startedMs));
    deps.schedule(async () => {
      try {
        const { error } = (await deps.getDb().rpc('agent_call_observe', {
          p_user: principal.userId, p_token: principal.tokenId, p_tool: tool.name, p_ok: outcomeOk, p_code: outcomeOk ? null : String(code).slice(0, 64), p_duration_ms: duration,
        })) ?? {};
        if (error) console.error('[agent-gateway.audit] write failed');
      } catch {
        console.error('[agent-gateway.audit] write failed');
      }
    });
  } catch {
    // scheduling is best effort; the response is already decided
  }
}

/**
 * @param {{ userId: string, tokenId: string, scopes: string[], expiresAt?: string }} principal result of resolveAgentPrincipal
 * @param {string} name tool name, e.g. "pa.goals.list"
 * @param {object} [args] the tool arguments (validated here; never trusted)
 * @param {object} [overrides] dependency overrides (tests)
 * @returns {Promise<{ok:true,tool:string,result:object}|{ok:false,code:string,status:number,message:string,retry_after_s?:number}>}
 */
export async function invokeTool(principal, name, args, overrides) {
  const deps = resolveDeps(overrides);
  const startedMs = deps.nowMs();
  const now = deps.now();
  let tool = null;
  try {
    if (!usablePrincipal(principal, now)) return failure('UNAUTHORIZED', 'authentication required');
    tool = getTool(name);
    if (!tool) return failure('NOT_FOUND', 'unknown tool');
    let outcome;
    try {
      if (tool.scope && !principal.scopes.includes(tool.scope)) throw new GatewayError('SCOPE_REQUIRED', `this token lacks the ${tool.scope} scope`);
      if (tool.feature && !(await deps.userHasFeature(principal.userId, tool.feature, { getDb: deps.getDb }))) {
        throw new GatewayError('FEATURE_NOT_GRANTED', 'this account has not been granted that capability; ask the PA owner');
      }
      const checked = validateInput(tool.inputSchema, args, tool.hints);
      if (!checked.ok) throw new GatewayError('INVALID_INPUT', checked.message);
      tool.check?.(checked.value, { now }); // cross-field rules JSON Schema cannot express; still before any quota or data
      const db = deps.getDb();
      const meter = deps.metered ? bindMeteredCall(db, principal, tool, now) : null;
      if (!meter) {
        for (const rateClass of tool.rateClasses) await takeRate(db, principal, rateClass, now);
      }
      const ctx = { principal, db, deps, now, meter, requestHash: null, idempotencyKey: null };
      if (tool.write) {
        ctx.idempotencyKey = checked.value.idempotency_key;
        ctx.requestHash = requestHash(tool, checked.value);
      }
      const raw = await tool.handler(checked.value, ctx);
      outcome = { ok: true, tool: tool.name, result: tool.project(raw, ctx) };
    } catch (error) {
      if (error instanceof GatewayError) {
        outcome = failure(error.code, error.message, { retry_after_s: error.retry_after_s });
      } else {
        console.error(`[agent-gateway] ${tool.name} failed unexpectedly`); // content-free: no message, no arguments
        outcome = failure('TEMPORARILY_UNAVAILABLE', 'temporarily unavailable');
      }
    }
    audit(deps, principal, tool, outcome.ok, outcome.ok ? null : outcome.code, startedMs);
    return outcome;
  } catch {
    return failure('TEMPORARILY_UNAVAILABLE', 'temporarily unavailable');
  }
}
