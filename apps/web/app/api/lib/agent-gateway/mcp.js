// app/api/lib/agent-gateway/mcp.js
// /api/mcp: the MCP Streamable HTTP server for protocol 2025-06-18 (agent gateway spec §2, §3.4, §4.1), stateless: every POST is
// authenticated on its own, there is no Mcp-Session-Id, no SSE stream and no server-initiated message.
//
//   POST request               -> 200 application/json, one JSON-RPC response (tool-level failures are results with isError, still 200)
//   POST notification/response -> 202, empty body
//   POST JSON array (batch)    -> 400 -32600     POST invalid JSON -> 400 -32700     POST not JSON-RPC -> 400 -32600
//   GET / DELETE               -> 405
// Methods: initialize, ping, tools/list (filtered by the token's scopes), tools/call. Everything else is -32601.
import { getTool, listToolsFor } from './registry.js';
import { invokeTool } from './invoke.js';
import {
  GATEWAY_VERSION, PROTOCOL_VERSION, REFUSALS, SERVER_NAME, authenticate, checkMediaTypes, checkProtocolHeader, empty, isPlainObject, json,
  methodNotAllowed, parseJson, preflight, readBody, refuse,
} from './transport.js';

const FACE = 'mcp';

const rpcResult = (id, result) => json(200, { jsonrpc: '2.0', id, result });
const rpcError = (id, code, message, data) => json(200, { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const validId = id => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

/** The MCP descriptor of a registry tool: exactly the fields the protocol defines (no internal scope/handler). */
const toDescriptor = tool => ({
  name: tool.name, description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations,
});

/** invokeTool's answer as a tools/call result. Failures are results with isError (never an HTTP status), carrying the stable code. */
export function toToolResult(outcome) {
  if (outcome.ok) return { content: [{ type: 'text', text: JSON.stringify(outcome.result) }], structuredContent: outcome.result, isError: false };
  const error = { code: outcome.code, message: outcome.message, ...(outcome.retry_after_s ? { retry_after_s: outcome.retry_after_s } : {}) };
  return { content: [{ type: 'text', text: JSON.stringify(error) }], isError: true };
}

const METHODS = Object.freeze({
  initialize(id, params) {
    if (typeof params.protocolVersion !== 'string') return rpcError(id, -32602, 'initialize requires protocolVersion');
    // Only 2025-06-18 is negotiated: whatever the client asked for, the answer is the one version this server speaks (the
    // client disconnects if it cannot). 2025-03-26 is not offered because it requires batch support (spec §3.4, r5).
    return rpcResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: GATEWAY_VERSION },
    });
  },
  ping: id => rpcResult(id, {}),
  'tools/list'(id, _params, principal) {
    return rpcResult(id, { tools: listToolsFor(principal.scopes).map(toDescriptor) });
  },
  async 'tools/call'(id, params, principal, deps) {
    if (typeof params.name !== 'string' || !params.name) return rpcError(id, -32602, 'tools/call requires a tool name');
    if (params.arguments !== undefined && !isPlainObject(params.arguments)) return rpcError(id, -32602, 'arguments must be an object');
    if (!getTool(params.name)) return rpcError(id, -32602, 'unknown tool');
    return rpcResult(id, toToolResult(await invokeTool(principal, params.name, params.arguments ?? {}, deps.invoke)));
  },
});

/**
 * @param {Request} request
 * @param {{ env?: object, principal?: object, invoke?: object }} [deps] test seams: environment, resolveAgentPrincipal deps, invokeTool overrides
 * @returns {Promise<Response>}
 */
export async function handleMcp(request, deps = {}) {
  try {
    const early = preflight(request, FACE, { env: deps.env });
    if (early) return early;
    if (request.method !== 'POST') return methodNotAllowed(FACE, 'POST');
    const auth = await authenticate(request, FACE, deps.principal);
    if (auth.response) return auth.response;
    const mediaRefusal = checkMediaTypes(request, FACE) ?? checkProtocolHeader(request, FACE);
    if (mediaRefusal) return mediaRefusal;
    const body = await readBody(request, FACE);
    if (body.response) return body.response;
    const parsed = parseJson(body.text, FACE);
    if (parsed.response) return parsed.response;
    return await dispatch(parsed.value, auth.principal, deps);
  } catch {
    console.error('[agent-gateway.mcp] unexpected failure');
    return refuse(FACE, { status: 500, code: 'INTERNAL_ERROR', message: 'internal error', rpc: -32603 });
  }
}

async function dispatch(message, principal, deps) {
  if (Array.isArray(message)) return refuse(FACE, { ...REFUSALS.INVALID_REQUEST, message: 'JSON-RPC batches are not supported by protocol 2025-06-18' });
  if (!isPlainObject(message) || message.jsonrpc !== '2.0') return refuse(FACE, REFUSALS.INVALID_REQUEST);
  const hasId = Object.hasOwn(message, 'id');
  if (typeof message.method !== 'string') {
    // A response to a server-initiated request (this server sends none): accepted and ignored.
    const isResponse = hasId && validId(message.id) && (Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error'));
    return isResponse ? empty(202) : refuse(FACE, REFUSALS.INVALID_REQUEST);
  }
  if (!hasId) return empty(202); // a notification (notifications/initialized, notifications/cancelled ...): no reply
  if (!validId(message.id)) return refuse(FACE, REFUSALS.INVALID_REQUEST);
  const { id } = message;
  if (!Object.hasOwn(METHODS, message.method)) return rpcError(id, -32601, 'method not found');
  const params = message.params === undefined ? {} : message.params;
  if (!isPlainObject(params)) return rpcError(id, -32602, 'params must be an object');
  return METHODS[message.method](id, params, principal, deps);
}
