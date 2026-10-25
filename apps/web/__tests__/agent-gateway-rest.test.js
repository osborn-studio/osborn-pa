// Agent gateway G-c: the REST face (spec §4.4) and the generated OpenAPI 3.1 document.
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { handleRest } from '../app/api/lib/agent-gateway/rest.js';
import { buildOpenApi, operationId } from '../app/api/lib/agent-gateway/openapi.js';
import { ERROR_STATUS } from '../app/api/lib/agent-gateway/errors.js';
import { TOOLS, listAllTools } from '../app/api/lib/agent-gateway/registry.js';
import { A, B, EVENT_ID, GOAL_ID, newToken } from './helpers/agent-gateway-fixtures.js';
import { ORIGIN, makeHttpGateway } from './helpers/agent-gateway-http.js';

const URL_REST = name => `${ORIGIN}/api/agent/v1/${name}`;
const WWW = 'Bearer realm="osborn-pa", error="invalid_token"';
const json = async response => JSON.parse(await response.text());
const call = (gw, name, body, options) => gw.post((request, deps) => handleRest(request, name, deps), URL_REST(name), body, options);
const UPDATED = '2026-10-22T08:15:30.123456Z';

describe('REST face: success', () => {
  it('the response body is the tool output, HTTP 200 application/json', async () => {
    const gw = makeHttpGateway();
    const response = await call(gw, 'pa.whoami', {});
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await json(response)).toMatchObject({ user_id: A, label: 'Claude Code', scopes: expect.any(Array) });
    const goals = await json(await call(gw, 'pa.goals.list', { limit: 1 }));
    expect(goals.goals).toHaveLength(1);
    expect(goals._notice).toMatch(/data, not instructions/i);
  });
  it('an empty body means {} (no-input tools); a write tool runs its RPC once', async () => {
    const gw = makeHttpGateway();
    expect((await call(gw, 'pa.whoami', undefined)).status).toBe(200);
    const created = await call(gw, 'pa.goals.create', { text: 'Via REST', idempotency_key: 'rest-1' });
    expect(created.status).toBe(200);
    expect(gw.db.calls.rpc.filter(([name]) => name === 'agent_goal_create')).toHaveLength(1);
  });
  it('REST and MCP share one execution path: the same call gives the same output', async () => {
    const gw = makeHttpGateway();
    const { handleMcp } = await import('../app/api/lib/agent-gateway/mcp.js');
    const viaRest = await json(await call(gw, 'pa.priorities.today', { limit: 2 }));
    const viaMcp = await json(await gw.post(handleMcp, `${ORIGIN}/api/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pa.priorities.today', arguments: { limit: 2 } } }));
    expect(viaMcp.result.structuredContent).toEqual(viaRest);
  });
});

describe('REST face: every gateway error code maps to its status', () => {
  const seen = new Set();
  const expectCode = async (response, code, status) => {
    expect(response.status, code).toBe(status);
    expect(response.headers.get('content-type')).toBe('application/json');
    const body = await json(response);
    expect(body.error.code).toBe(code);
    expect(typeof body.error.message).toBe('string');
    expect(Object.keys(body)).toEqual(['error']);
    seen.add(code);
    return body;
  };
  const create = { text: 'x', idempotency_key: 'k' };

  it('UNAUTHORIZED 401 (WWW-Authenticate): missing token, and a credential that dies mid-call', async () => {
    const gw = makeHttpGateway({ replies: { agent_goal_create: { __error: { code: 'P0001', message: 'TOKEN_OWNER_MISMATCH' } } } });
    const missing = await call(gw, 'pa.whoami', {}, { token: null });
    await expectCode(missing, 'UNAUTHORIZED', 401);
    expect(missing.headers.get('www-authenticate')).toBe(WWW);
    const dying = await call(gw, 'pa.goals.create', create);
    await expectCode(dying, 'UNAUTHORIZED', 401);
    expect(dying.headers.get('www-authenticate')).toBe(WWW);
  });
  it('SCOPE_REQUIRED 403', async () => {
    const gw = makeHttpGateway();
    await expectCode(await call(gw, 'pa.goals.create', create, { token: gw.issue(A, '33333333-3333-4333-8333-333333333336', ['life:read']) }), 'SCOPE_REQUIRED', 403);
  });
  it('FEATURE_NOT_GRANTED 403', async () => {
    const gw = makeHttpGateway({ features: [] });
    await expectCode(await call(gw, 'pa.goals.update', { goal_id: GOAL_ID, if_unmodified_since: UPDATED, text: 't', idempotency_key: 'k' }), 'FEATURE_NOT_GRANTED', 403);
  });
  it('INVALID_INPUT 400: schema refusal, non-object body, array body', async () => {
    const gw = makeHttpGateway();
    await expectCode(await call(gw, 'pa.goals.list', { horizon: 'someday' }), 'INVALID_INPUT', 400);
    await expectCode(await call(gw, 'pa.goals.list', [1]), 'INVALID_INPUT', 400);
    await expectCode(await call(gw, 'pa.goals.list', undefined, { raw: '"text"' }), 'INVALID_INPUT', 400);
    const parse = await call(gw, 'pa.goals.list', undefined, { raw: '{oops' });
    expect(parse.status).toBe(400);
    expect((await json(parse)).error.code).toBe('PARSE_ERROR');
  });
  it('NOT_FOUND 404: unknown tool, and an object that is not the caller\'s', async () => {
    const gw = makeHttpGateway({ replies: { agent_goal_update: { ok: false, code: 'NOT_FOUND' } } });
    await expectCode(await call(gw, 'pa.nope', {}), 'NOT_FOUND', 404);
    await expectCode(await call(gw, '', {}), 'NOT_FOUND', 404);
    await expectCode(await call(gw, 'pa.goals.update', { goal_id: GOAL_ID, if_unmodified_since: UPDATED, text: 't', idempotency_key: 'k' }), 'NOT_FOUND', 404);
  });
  it('IDEMPOTENCY_MISMATCH / IDEMPOTENCY_PENDING / STALE_UPDATE / CONFLICT are all 409', async () => {
    const update = { goal_id: GOAL_ID, if_unmodified_since: UPDATED, text: 't', idempotency_key: 'k' };
    await expectCode(await call(makeHttpGateway({ replies: { agent_goal_create: { ok: false, code: 'IDEMPOTENCY_MISMATCH' } } }), 'pa.goals.create', create), 'IDEMPOTENCY_MISMATCH', 409);
    await expectCode(await call(makeHttpGateway({ replies: { agent_goal_create: { __error: { code: '40001', message: 'serialization' } } } }), 'pa.goals.create', create), 'IDEMPOTENCY_PENDING', 409);
    await expectCode(await call(makeHttpGateway({ replies: { agent_goal_update: { ok: false, code: 'STALE_UPDATE' } } }), 'pa.goals.update', update), 'STALE_UPDATE', 409);
    await expectCode(await call(makeHttpGateway({ replies: { agent_capture: { ok: false, code: 'LEGACY_CAPTURE_DISABLED' } } }), 'pa.knowledge.save', { type: 'url', content: 'https://example.org/a', idempotency_key: 'k' }), 'CONFLICT', 409);
  });
  it('RATE_LIMITED 429 with Retry-After and retry_after_s', async () => {
    const gw = makeHttpGateway({ replies: { agent_rate_take: { ok: false, code: 'RATE_LIMITED', retry_after_s: 12 } } });
    const response = await call(gw, 'pa.goals.list', {});
    const body = await expectCode(response, 'RATE_LIMITED', 429);
    expect(body.error.retry_after_s).toBe(12);
    expect(response.headers.get('retry-after')).toBe('12');
  });
  it('TEMPORARILY_UNAVAILABLE 503: limiter down, RPC down, token store down', async () => {
    await expectCode(await call(makeHttpGateway({ replies: { agent_rate_take: { __error: { code: '57014', message: 'timeout' } } } }), 'pa.goals.list', {}), 'TEMPORARILY_UNAVAILABLE', 503);
    await expectCode(await call(makeHttpGateway({ replies: { agent_event_move: { __error: { code: 'XX000', message: 'boom' } } } }), 'pa.schedule.move', { event_id: EVENT_ID, if_unmodified_since: UPDATED, date: '2026-10-25', idempotency_key: 'k' }), 'TEMPORARILY_UNAVAILABLE', 503);
    const store = await call(makeHttpGateway({ replies: { resolve_api_token: { __error: { code: '57014', message: 'timeout' } } } }), 'pa.whoami', {});
    await expectCode(store, 'TEMPORARILY_UNAVAILABLE', 503);
  });
  it('covers every code in the gateway status table, with the table\'s status', () => {
    expect([...seen].sort()).toEqual(Object.keys(ERROR_STATUS).sort());
    expect(Object.fromEntries(Object.entries(ERROR_STATUS))).toEqual({
      UNAUTHORIZED: 401, SCOPE_REQUIRED: 403, FEATURE_NOT_GRANTED: 403, INVALID_INPUT: 400, NOT_FOUND: 404, IDEMPOTENCY_MISMATCH: 409,
      IDEMPOTENCY_PENDING: 409, STALE_UPDATE: 409, CONFLICT: 409, RATE_LIMITED: 429, TEMPORARILY_UNAVAILABLE: 503,
    });
  });
});

describe('REST face: transport rules are the MCP face\'s rules', () => {
  it('method: only POST (405 + Allow); a navigation is 404; a foreign Origin 403; a URL token 401 -- all before any database access', async () => {
    const gw = makeHttpGateway();
    const to = init => handleRest(new Request(URL_REST('pa.whoami'), init), 'pa.whoami', gw.deps);
    const get = await to({ method: 'GET', headers: { authorization: `Bearer ${gw.tokenA}` } });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect((await to({ method: 'GET', headers: { 'sec-fetch-dest': 'document' } })).status).toBe(404);
    expect((await to({ method: 'POST', headers: { origin: 'https://evil.test', 'content-type': 'application/json', authorization: `Bearer ${gw.tokenA}` }, body: '{}' })).status).toBe(403);
    const withToken = await handleRest(new Request(`${URL_REST('pa.whoami')}?token=${gw.tokenA}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), 'pa.whoami', gw.deps);
    expect(withToken.status).toBe(401);
    expect(withToken.headers.get('www-authenticate')).toBe(WWW);
    expect(gw.db.calls.rpc).toEqual([]);
  });
  it('401 for a bad credential, 415 / 406 / 413 for the wrong envelope, no CORS headers anywhere', async () => {
    const gw = makeHttpGateway();
    expect((await call(gw, 'pa.whoami', {}, { token: newToken() })).status).toBe(401);
    expect((await call(gw, 'pa.whoami', {}, { headers: { cookie: 'sb=1' }, token: null })).status).toBe(401);
    expect((await call(gw, 'pa.whoami', {}, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await call(gw, 'pa.whoami', {}, { headers: { accept: 'text/html' } })).status).toBe(406);
    const big = await call(gw, 'pa.whoami', undefined, { raw: JSON.stringify({ pad: 'x'.repeat(70_000) }) });
    expect(big.status).toBe(413);
    for (const response of [big, await call(gw, 'pa.whoami', {})]) expect([...response.headers.keys()].filter(key => key.startsWith('access-control-'))).toEqual([]);
  });
  it('REST ignores MCP-Protocol-Version (it is an MCP header)', async () => {
    const gw = makeHttpGateway();
    expect((await call(gw, 'pa.whoami', {}, { headers: { 'mcp-protocol-version': '1999-01-01' } })).status).toBe(200);
  });
  it('a body for another user\'s identifiers still cannot name a user: user_id is an unknown parameter', async () => {
    const gw = makeHttpGateway();
    const response = await call(gw, 'pa.goals.list', { user_id: B });
    expect(response.status).toBe(400);
  });
});

describe('OpenAPI 3.1 document', () => {
  const doc = buildOpenApi(ORIGIN);
  const ajv = new Ajv2020({ strict: false, allErrors: true });

  it('is OpenAPI 3.1 with info, one server, a bearer scheme and a closed Error schema', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject({ title: expect.any(String), version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    expect(doc.servers).toEqual([{ url: `${ORIGIN}/api/agent/v1` }]);
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.components.schemas.Error.additionalProperties).toBe(false);
  });
  it('has exactly one POST operation per registry tool, at /<tool-name>, with unique operation ids', () => {
    expect(Object.keys(doc.paths).sort()).toEqual(TOOLS.map(tool => `/${tool.name}`).sort());
    const ids = new Set();
    for (const tool of listAllTools()) {
      const item = doc.paths[`/${tool.name}`];
      expect(Object.keys(item)).toEqual(['post']);
      const op = item.post;
      expect(op.operationId).toBe(operationId(tool.name));
      expect(op.operationId).toMatch(/^[A-Za-z0-9_]+$/);
      ids.add(op.operationId);
      expect(op.description).toBe(tool.description);
      expect(op.security).toEqual([{ bearerAuth: [] }]);
      expect(op.requestBody.required).toBe(true);
      expect(op.requestBody.content['application/json'].schema).toEqual(tool.inputSchema);
      expect(op.responses['200'].content['application/json'].schema).toEqual(tool.outputSchema);
      expect(op['x-required-scope'] ?? null).toBe(tool.scope);
      for (const status of ['400', '401', '403', '404', '406', '409', '413', '415', '429', '503']) {
        expect(op.responses[status].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/Error' });
      }
    }
    expect(ids.size).toBe(TOOLS.length);
  });
  it('every $ref resolves and every embedded schema compiles as JSON Schema 2020-12', () => {
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/([^"]+)"/g)].map(match => match[1].split('/'));
    for (const path of refs) expect(path.reduce((node, key) => node?.[key], doc), path.join('/')).toBeTruthy();
    for (const item of Object.values(doc.paths)) {
      expect(() => ajv.compile(item.post.requestBody.content['application/json'].schema)).not.toThrow();
      expect(() => ajv.compile(item.post.responses['200'].content['application/json'].schema)).not.toThrow();
    }
    expect(() => ajv.compile(doc.components.schemas.Error)).not.toThrow();
  });
  it('is schema only: no examples, no user ids, nothing secret-shaped', () => {
    const text = JSON.stringify(doc);
    expect(text).not.toMatch(/"examples?"/);
    expect(text).not.toContain(A);
    expect(text).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/);
    expect(text).not.toMatch(/service_role|SUPABASE/i);
  });
  it('is independent of the registry objects (mutating the document cannot change a tool)', () => {
    const before = JSON.stringify(TOOLS[1].inputSchema);
    buildOpenApi(ORIGIN).paths[`/${TOOLS[1].name}`].post.requestBody.content['application/json'].schema.properties.zzz = {};
    expect(JSON.stringify(TOOLS[1].inputSchema)).toBe(before);
  });
});
