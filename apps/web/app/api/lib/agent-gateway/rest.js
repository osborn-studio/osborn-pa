// app/api/lib/agent-gateway/rest.js
// The REST face (agent gateway spec §4.4): POST /api/agent/v1/<tool-name>, the request body is the tool input and the response body
// is the tool output, from the same invokeTool as /api/mcp, behind the same guards (transport.js).
//
//   200 + tool output                     success
//   400/401/403/404/409/429/503 + { error: { code, message, retry_after_s? } }   the status table in errors.js (ERROR_STATUS)
//   401 + WWW-Authenticate, 403 ORIGIN_FORBIDDEN, 404 (page navigation / unknown tool), 406, 413, 415, 405 as in transport.js
// A 429/503 that carries retry_after_s also sets Retry-After. An empty body is accepted as {} (pa.whoami and friends take no input).
import { invokeTool } from './invoke.js';
import {
  REFUSALS, authenticate, checkMediaTypes, isPlainObject, json, methodNotAllowed, parseJson, preflight, readBody, refuse,
} from './transport.js';

const FACE = 'rest';

/**
 * @param {Request} request
 * @param {string|undefined} toolName the single path segment after /api/agent/v1/ (e.g. "pa.goals.list")
 * @param {{ env?: object, principal?: object, invoke?: object }} [deps]
 */
export async function handleRest(request, toolName, deps = {}) {
  try {
    const early = preflight(request, FACE, { env: deps.env });
    if (early) return early;
    if (request.method !== 'POST') return methodNotAllowed(FACE, 'POST');
    const auth = await authenticate(request, FACE, deps.principal);
    if (auth.response) return auth.response;
    const mediaRefusal = checkMediaTypes(request, FACE);
    if (mediaRefusal) return mediaRefusal;
    const body = await readBody(request, FACE);
    if (body.response) return body.response;
    let args = {};
    if (body.text.trim() !== '') {
      const parsed = parseJson(body.text, FACE);
      if (parsed.response) return parsed.response;
      args = parsed.value;
      if (!isPlainObject(args)) return refuse(FACE, { ...REFUSALS.INVALID_REQUEST, message: 'the body must be a JSON object' });
    }
    const outcome = await invokeTool(auth.principal, typeof toolName === 'string' ? toolName : '', args, deps.invoke);
    if (outcome.ok) return json(200, outcome.result);
    // A credential that stops being valid mid-call (revoked, account being deleted) is a 401 like any other.
    return refuse(FACE, { ...(outcome.status === 401 ? REFUSALS.UNAUTHORIZED : {}), status: outcome.status, code: outcome.code, message: outcome.message, retry_after_s: outcome.retry_after_s });
  } catch {
    console.error('[agent-gateway.rest] unexpected failure');
    return refuse(FACE, { status: 500, code: 'INTERNAL_ERROR', message: 'internal error' });
  }
}
