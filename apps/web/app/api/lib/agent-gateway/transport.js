// app/api/lib/agent-gateway/transport.js
// The guards both HTTP faces share (agent gateway spec §2, §3.4): /api/mcp (JSON-RPC, mcp.js) and /api/agent/v1/* (REST, rest.js)
// call the same functions in the same order, so a request is refused for the same reason with the same status on either face.
//   order:  preflight (Sec-Fetch-Dest, Origin, token-in-URL) -> method -> authenticate -> content type / Accept -> body size -> parse
// Nothing here reads user data; the only database access is the credential lookup inside resolveAgentPrincipal.
//
// A failure is rendered per face: the MCP face answers a JSON-RPC error object (so a generic MCP client can show the message),
// the REST face answers { error: { code, message } }. The HTTP status is the contract; the body is explanatory.
import { resolveAgentPrincipal } from './principal.js';

export const PROTOCOL_VERSION = '2025-06-18';
export const SERVER_NAME = 'osborn-pa';
export const GATEWAY_VERSION = '1.0.0';
export const MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_PUBLIC_ORIGINS = Object.freeze(['https://osbornpa.com', 'https://www.osbornpa.com']);

const WWW_AUTHENTICATE = 'Bearer realm="osborn-pa", error="invalid_token"';
const BASE_HEADERS = Object.freeze({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
const TOKEN_PARAM = /^(access_)?token$/i;

/** Origins allowed to send a request that carries an Origin header (PA_PUBLIC_ORIGINS, comma separated; default: the two public hosts). */
export function allowedOrigins(env = process.env) {
  const parsed = String(env?.PA_PUBLIC_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean).flatMap(entry => {
    try {
      const url = new URL(entry);
      return url.protocol === 'https:' || url.protocol === 'http:' ? [url.origin] : [];
    } catch { return []; }
  });
  return parsed.length ? [...new Set(parsed)] : [...DEFAULT_PUBLIC_ORIGINS];
}

/** A JSON response with the gateway's standing headers (no CORS headers, ever; nothing cacheable unless the caller says so). */
export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', ...headers } });
}

/** A body-less response (202, 405 ...). */
export function empty(status, headers = {}) {
  return new Response(null, { status, headers: { ...BASE_HEADERS, ...headers } });
}

/**
 * Render a refusal for a face.
 * @param {'mcp'|'rest'} face
 * @param {{ status: number, code: string, message: string, rpc?: number, retry_after_s?: number, headers?: object }} refusal
 */
export function refuse(face, { status, code, message, rpc, retry_after_s: retryAfter, headers = {} }) {
  const extra = Number.isInteger(retryAfter) && retryAfter > 0 ? { retry_after_s: retryAfter } : {};
  const out = { ...headers };
  if (extra.retry_after_s && !out['Retry-After']) out['Retry-After'] = String(retryAfter);
  if (face === 'mcp') {
    return json(status, { jsonrpc: '2.0', id: null, error: { code: rpc ?? -32000, message, data: { code, http_status: status, ...extra } } }, out);
  }
  return json(status, { error: { code, message, ...extra } }, out);
}

/** Same as refuse(), for the failures every request can hit before a method is known. */
const REFUSALS = Object.freeze({
  NOT_FOUND: { status: 404, code: 'NOT_FOUND', message: 'not found' },
  ORIGIN_FORBIDDEN: { status: 403, code: 'ORIGIN_FORBIDDEN', message: 'this origin may not call the gateway' },
  UNAUTHORIZED: { status: 401, code: 'UNAUTHORIZED', message: 'authentication required', headers: { 'WWW-Authenticate': WWW_AUTHENTICATE } },
  UNAVAILABLE: { status: 503, code: 'TEMPORARILY_UNAVAILABLE', message: 'temporarily unavailable', retry_after_s: 1 },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' },
  NOT_ACCEPTABLE: { status: 406, code: 'NOT_ACCEPTABLE', message: 'Accept must include application/json' },
  TOO_LARGE: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: `the request body may not exceed ${MAX_BODY_BYTES} bytes` },
  UNSUPPORTED_PROTOCOL_VERSION: { status: 400, code: 'UNSUPPORTED_PROTOCOL_VERSION', message: `only MCP protocol version ${PROTOCOL_VERSION} is supported`, rpc: -32600 },
  PARSE_ERROR: { status: 400, code: 'PARSE_ERROR', message: 'the body is not valid JSON', rpc: -32700 },
  INVALID_REQUEST: { status: 400, code: 'INVALID_INPUT', message: 'the body is not a valid request', rpc: -32600 },
  METHOD_NOT_ALLOWED: { status: 405, code: 'METHOD_NOT_ALLOWED', message: 'method not allowed' },
});
export { REFUSALS };

/**
 * Checks that need no credential and no body, in this order: a page navigation (404), a foreign Origin (403), a token in the URL (401,
 * never parsed). A request without an Origin header (CLI, desktop app, server to server) passes. `documentGuard: false` skips the
 * navigation rule for the public OpenAPI file, which a person legitimately opens in a browser tab.
 * @returns {Response|null} the refusal, or null to continue
 */
export function preflight(request, face, { env = process.env, documentGuard = true } = {}) {
  if (documentGuard && request.headers.get('sec-fetch-dest')?.trim().toLowerCase() === 'document') return refuse(face, REFUSALS.NOT_FOUND);
  const origin = request.headers.get('origin');
  if (origin !== null && !allowedOrigins(env).includes(origin.trim())) return refuse(face, REFUSALS.ORIGIN_FORBIDDEN);
  let search;
  try { search = new URL(request.url).searchParams; } catch { return refuse(face, REFUSALS.UNAUTHORIZED); }
  for (const name of search.keys()) if (TOKEN_PARAM.test(name)) return refuse(face, REFUSALS.UNAUTHORIZED);
  return null;
}

/** 405 with an Allow header. */
export function methodNotAllowed(face, allow) {
  return refuse(face, { ...REFUSALS.METHOD_NOT_ALLOWED, headers: { Allow: allow } });
}

/**
 * The only credential is `Authorization: Bearer <agent token>`.
 * @returns {Promise<{ principal: object } | { response: Response }>}
 */
export async function authenticate(request, face, principalDeps) {
  const principal = await resolveAgentPrincipal(request, principalDeps);
  if (principal.ok) return { principal };
  return { response: refuse(face, principal.status === 503 ? REFUSALS.UNAVAILABLE : REFUSALS.UNAUTHORIZED) };
}

// Content-Type must be application/json. Accept must allow it: absent, or a range of application/json, application/ + wildcard,
// or the full wildcard, with q > 0 (RFC 9110 semantics; the spec's "must include application/json" is read that way).
export function checkMediaTypes(request, face) {
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return refuse(face, REFUSALS.UNSUPPORTED_MEDIA_TYPE);
  const accept = request.headers.get('accept');
  if (accept !== null && !acceptsJson(accept)) return refuse(face, REFUSALS.NOT_ACCEPTABLE);
  return null;
}

export function acceptsJson(accept) {
  return String(accept).split(',').some(part => {
    const [range, ...params] = part.split(';').map(piece => piece.trim().toLowerCase());
    if (!['application/json', 'application/*', '*/*'].includes(range)) return false;
    const q = params.map(param => /^q=([0-9.]+)$/.exec(param)?.[1]).find(value => value !== undefined);
    return q === undefined || Number(q) > 0;
  });
}

/** MCP-Protocol-Version: 2025-06-18 or absent (treated the same); anything else is a 400. */
export function checkProtocolHeader(request, face) {
  const version = request.headers.get('mcp-protocol-version');
  return version === null || version.trim() === PROTOCOL_VERSION ? null : refuse(face, REFUSALS.UNSUPPORTED_PROTOCOL_VERSION);
}

/**
 * Read at most MAX_BODY_BYTES (declared length first, then counted while streaming so a lying or chunked sender is cut off).
 * @returns {Promise<{ text: string } | { response: Response }>}
 */
export async function readBody(request, face) {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > MAX_BODY_BYTES) return { response: refuse(face, REFUSALS.TOO_LARGE) };
  if (!request.body) return { text: '' };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return { response: refuse(face, REFUSALS.TOO_LARGE) };
      }
      chunks.push(value);
    }
  } catch {
    return { response: refuse(face, REFUSALS.PARSE_ERROR) };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch {
    return { response: refuse(face, REFUSALS.PARSE_ERROR) };
  }
}

/** JSON.parse that returns { value } or { response } (400 PARSE_ERROR). */
export function parseJson(text, face) {
  try { return { value: JSON.parse(text) }; } catch { return { response: refuse(face, REFUSALS.PARSE_ERROR) }; }
}

export const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
