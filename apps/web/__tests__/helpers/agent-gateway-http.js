// A gateway wired for the HTTP faces: real resolveAgentPrincipal + real invokeTool over the fake database, two users' agent tokens,
// the public origin pinned. Everything is generated; no real credential or network is involved.
import { hashToken } from '../../app/api/lib/auth/api-token.js';
import { A, ALL_SCOPES, B, FUTURE, NOW, TOKEN_A, TOKEN_B, newToken } from './agent-gateway-fixtures.js';
import { makeGateway } from './agent-gateway-harness.js';

export const ORIGIN = 'https://pa.test';

/** @param {{ scopes?: string[], features?: string[], replies?: object, services?: object }} [options] */
export function makeHttpGateway({ scopes = ALL_SCOPES, features, replies = {}, services } = {}) {
  const tokens = new Map();
  const issue = (userId, tokenId, tokenScopes = scopes, extra = {}) => {
    const token = newToken();
    tokens.set(hashToken(token), { ok: true, id: tokenId, user_id: userId, kind: 'agent', scopes: tokenScopes, expires_at: FUTURE, ...extra });
    return token;
  };
  const gateway = makeGateway({
    replies: { resolve_api_token: params => tokens.get(params.p_hash) ?? { ok: false, code: 'NOT_FOUND' }, ...replies },
    ...(features ? { features } : {}),
    ...(services ? { services } : {}),
  });
  const deps = {
    env: { PA_PUBLIC_ORIGINS: ORIGIN },
    principal: { getDb: () => gateway.db, now: () => NOW },
    invoke: gateway.deps,
  };
  const tokenA = issue(A, TOKEN_A);
  const tokenB = issue(B, TOKEN_B);
  /** fetch() that runs a handler in process. */
  const fetchVia = handler => (input, init) => handler(new Request(input, init), deps);
  /** A POST with the headers a well-behaved client sends; overrides win (null removes a header). */
  const post = (handler, url, body, { token = tokenA, headers = {}, raw } = {}) => {
    const merged = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
    for (const key of Object.keys(merged)) if (merged[key] === null) delete merged[key];
    return handler(new Request(url, { method: 'POST', headers: merged, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }), deps);
  };
  return { ...gateway, deps, tokens, issue, tokenA, tokenB, fetchVia, post };
}
