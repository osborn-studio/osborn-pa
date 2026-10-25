// Agent gateway G-c: MCP protocol conformance of /api/mcp (spec §3.4, §4.1, §9 G-c row). The official SDK client
// (StreamableHTTPClientTransport) is pointed at the handler in process through its `fetch` option; the wire-level cases drive the
// handler with raw requests. Everything below the transport is the real invokeTool over a fake database.
import { describe, expect, it } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { handleMcp } from '../app/api/lib/agent-gateway/mcp.js';
import { TOOLS } from '../app/api/lib/agent-gateway/registry.js';
import { GATEWAY_VERSION, MAX_BODY_BYTES } from '../app/api/lib/agent-gateway/transport.js';
import { A, newToken } from './helpers/agent-gateway-fixtures.js';
import { ORIGIN, makeHttpGateway } from './helpers/agent-gateway-http.js';

const URL_MCP = `${ORIGIN}/api/mcp`;
const WWW = 'Bearer realm="osborn-pa", error="invalid_token"';
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } };
const json = async response => JSON.parse(await response.text());

/** An SDK client connected to the handler; `log` records every HTTP exchange the SDK made. */
async function connect(gw, token = gw.tokenA) {
  const log = [];
  const inner = gw.fetchVia(handleMcp);
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    const response = await inner(request.clone());
    log.push({ method: request.method, headers: Object.fromEntries(request.headers), status: response.status, responseHeaders: Object.fromEntries(response.headers) });
    return response;
  };
  const client = new Client({ name: 'conformance', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP), { fetch, requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  return { client, transport, log };
}

describe('official SDK client over Streamable HTTP', () => {
  it('initialize: negotiates 2025-06-18, advertises tools only, identifies as osborn-pa, no session id', async () => {
    const gw = makeHttpGateway();
    const { client, log } = await connect(gw);
    expect(client.getServerVersion()).toMatchObject({ name: 'osborn-pa', version: GATEWAY_VERSION });
    expect(client.getServerCapabilities()).toEqual({ tools: {} });
    // initialize (200), notifications/initialized (202), and the SDK's optional GET stream (405: the server offers none)
    const posts = log.filter(entry => entry.method === 'POST');
    expect(posts[0].status).toBe(200);
    expect(posts[1].status).toBe(202);
    expect(log.filter(entry => entry.method === 'GET').every(entry => entry.status === 405)).toBe(true);
    expect(log.every(entry => !('mcp-session-id' in entry.responseHeaders))).toBe(true);
    expect(log.every(entry => !Object.keys(entry.responseHeaders).some(key => key.startsWith('access-control-')))).toBe(true);
    await client.close();
  });

  it('later requests carry MCP-Protocol-Version 2025-06-18 and are accepted', async () => {
    const gw = makeHttpGateway();
    const { client, log } = await connect(gw);
    await client.listTools();
    const last = log.filter(entry => entry.method === 'POST').at(-1);
    expect(last.headers['mcp-protocol-version']).toBe('2025-06-18');
    expect(last.status).toBe(200);
    await client.close();
  });

  it('tools/list returns the registry as MCP descriptors (name, description, inputSchema, outputSchema, annotations; no internals)', async () => {
    const gw = makeHttpGateway();
    const { client } = await connect(gw);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(TOOLS.map(tool => tool.name));
    for (const tool of tools) {
      expect(Object.keys(tool).sort()).toEqual(['annotations', 'description', 'inputSchema', 'name', 'outputSchema']);
      expect(tool.inputSchema.type).toBe('object');
    }
    await client.close();
  });

  it('tools/list is filtered by the token scopes (no scope, not listed); pa.whoami is always there', async () => {
    const gw = makeHttpGateway();
    const readOnly = gw.issue(A, '33333333-3333-4333-8333-333333333334', ['life:read']);
    const { client } = await connect(gw, readOnly);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(TOOLS.filter(tool => tool.scope === null || tool.scope === 'life:read').map(tool => tool.name));
    expect(names).toContain('pa.whoami');
    expect(names).toContain('pa.goals.list');
    expect(names).not.toContain('pa.goals.create');
    expect(names).not.toContain('pa.knowledge.search');
    await client.close();
  });

  it('tools/call happy path: structured content validates against the declared outputSchema (the SDK enforces it) and equals the text block', async () => {
    const gw = makeHttpGateway();
    const { client } = await connect(gw);
    await client.listTools(); // lets the SDK cache the output validators
    const whoami = await client.callTool({ name: 'pa.whoami', arguments: {} });
    expect(whoami.isError).toBe(false);
    expect(whoami.structuredContent).toMatchObject({ user_id: A, label: 'Claude Code' });
    expect(JSON.parse(whoami.content[0].text)).toEqual(whoami.structuredContent);
    const goals = await client.callTool({ name: 'pa.goals.list', arguments: { limit: 5 } });
    expect(goals.isError).toBe(false);
    expect(goals.structuredContent.goals).toHaveLength(1);
    const created = await client.callTool({ name: 'pa.goals.create', arguments: { text: 'Via MCP', idempotency_key: 'sdk-1' } });
    expect(created.isError).toBe(false);
    expect(gw.db.calls.rpc.filter(([name]) => name === 'agent_goal_create')).toHaveLength(1);
    await client.close();
  });

  it('tool-level failures are results with isError and a stable code, over HTTP 200', async () => {
    const gw = makeHttpGateway();
    const readOnly = gw.issue(A, '33333333-3333-4333-8333-333333333335', ['life:read']);
    const { client, log } = await connect(gw, readOnly);
    const scope = await client.callTool({ name: 'pa.goals.create', arguments: { text: 'x', idempotency_key: 'k' } });
    expect(scope.isError).toBe(true);
    expect(JSON.parse(scope.content[0].text)).toMatchObject({ code: 'SCOPE_REQUIRED' });
    const invalid = await client.callTool({ name: 'pa.goals.list', arguments: { horizon: 'someday' } });
    expect(invalid.isError).toBe(true);
    expect(JSON.parse(invalid.content[0].text).code).toBe('INVALID_INPUT');
    expect(log.filter(entry => entry.method === 'POST').slice(-2).map(entry => entry.status)).toEqual([200, 200]);
    await client.close();
  });

  it('RATE_LIMITED carries retry_after_s inside the result; TEMPORARILY_UNAVAILABLE is a result too', async () => {
    const limited = makeHttpGateway({ replies: { agent_rate_take: { ok: false, code: 'RATE_LIMITED', retry_after_s: 7 } } });
    const first = await connect(limited);
    const result = await first.client.callTool({ name: 'pa.goals.list', arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ code: 'RATE_LIMITED', message: 'rate limit exceeded', retry_after_s: 7 });
    expect(first.log.at(-1).status).toBe(200);
    await first.client.close();
    const down = makeHttpGateway({ replies: { agent_rate_take: { __error: { code: '57014', message: 'timeout' } } } });
    const second = await connect(down);
    const outage = await second.client.callTool({ name: 'pa.goals.list', arguments: {} });
    expect(outage.isError).toBe(true);
    expect(JSON.parse(outage.content[0].text).code).toBe('TEMPORARILY_UNAVAILABLE');
    await second.client.close();
  });

  it('ping works and an unknown tool name is a JSON-RPC -32602 error (not a tool result)', async () => {
    const gw = makeHttpGateway();
    const { client } = await connect(gw);
    await expect(client.ping()).resolves.toEqual({});
    await expect(client.callTool({ name: 'pa.nope', arguments: {} })).rejects.toMatchObject({ code: -32602 });
    await client.close();
  });

  it('an invalid token cannot connect: the SDK sees the 401', async () => {
    const gw = makeHttpGateway();
    await expect(connect(gw, newToken())).rejects.toThrow();
  });
});

describe('wire protocol', () => {
  const rpc = (gw, body, options) => gw.post(handleMcp, URL_MCP, body, options);

  it('initialize result: version, capabilities, serverInfo; an older requested version still gets 2025-06-18', async () => {
    const gw = makeHttpGateway();
    for (const requested of ['2025-06-18', '2025-03-26', '2024-11-05', '2099-01-01']) {
      const response = await rpc(gw, { ...INIT, params: { ...INIT.params, protocolVersion: requested } });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(await json(response)).toEqual({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'osborn-pa', version: GATEWAY_VERSION } } });
    }
  });

  it('initialize without protocolVersion is -32602 (HTTP 200: the request was well-formed JSON-RPC)', async () => {
    const response = await rpc(makeHttpGateway(), { jsonrpc: '2.0', id: 'a', method: 'initialize', params: {} });
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ id: 'a', error: { code: -32602 } });
  });

  it('echoes numeric and string ids', async () => {
    const gw = makeHttpGateway();
    expect((await json(await rpc(gw, { jsonrpc: '2.0', id: 0, method: 'ping' }))).id).toBe(0);
    expect((await json(await rpc(gw, { jsonrpc: '2.0', id: 'req-9', method: 'ping' }))).id).toBe('req-9');
  });

  it('notifications/initialized -> 202 with an empty body; so is any other notification and any client response', async () => {
    const gw = makeHttpGateway();
    for (const message of [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
      { jsonrpc: '2.0', method: 'something/unknown' },
      { jsonrpc: '2.0', id: 'srv-1', result: {} },
      { jsonrpc: '2.0', id: 'srv-2', error: { code: -32000, message: 'no' } },
    ]) {
      const response = await rpc(gw, message);
      expect(response.status, JSON.stringify(message)).toBe(202);
      expect(await response.text()).toBe('');
    }
  });

  it('a JSON-RPC batch (what a 2025-03-26 client sends) is 400 -32600, whatever it contains', async () => {
    const gw = makeHttpGateway();
    for (const batch of [[INIT, { jsonrpc: '2.0', method: 'notifications/initialized' }], [], [{ jsonrpc: '2.0', id: 2, method: 'ping' }]]) {
      const response = await rpc(gw, batch, { headers: { 'mcp-protocol-version': '2025-06-18' } });
      expect(response.status).toBe(400);
      expect((await json(response)).error.code).toBe(-32600);
    }
    // the batch is refused before it is executed
    expect(gw.db.calls.rpc.filter(([name]) => name !== 'resolve_api_token')).toEqual([]);
  });

  it('invalid JSON is 400 -32700; valid JSON that is not a JSON-RPC message is 400 -32600', async () => {
    const gw = makeHttpGateway();
    const parse = await rpc(gw, undefined, { raw: '{"jsonrpc":' });
    expect(parse.status).toBe(400);
    expect((await json(parse)).error.code).toBe(-32700);
    expect((await rpc(gw, undefined, { raw: '' })).status).toBe(400);
    for (const bad of [{}, { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }, { jsonrpc: '2.0', id: null, method: 'ping' }, { jsonrpc: '2.0', id: {}, method: 'ping' },
      { jsonrpc: '2.0', id: true, method: 'ping' }, { jsonrpc: '2.0', id: 1, method: 7 }, { jsonrpc: '2.0', id: 1, result: {}, error: {} }, 'ping', 7, null]) {
      const response = await rpc(gw, bad);
      expect(response.status, JSON.stringify(bad)).toBe(400);
      expect((await json(response)).error.code).toBe(-32600);
    }
  });

  it('unknown methods are -32601 (including prototype names); resources/prompts are not implemented', async () => {
    const gw = makeHttpGateway();
    for (const method of ['resources/list', 'prompts/list', 'sampling/createMessage', 'tools/nope', '__proto__', 'constructor', 'toString', '']) {
      const response = await rpc(gw, { jsonrpc: '2.0', id: 3, method });
      expect(response.status, method).toBe(200);
      expect(await json(response), method).toMatchObject({ id: 3, error: { code: -32601 } });
    }
  });

  it('invalid params are -32602', async () => {
    const gw = makeHttpGateway();
    for (const message of [
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: {} },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 7 } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pa.whoami', arguments: [] } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pa.whoami', arguments: 'x' } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: ['pa.whoami'] },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pa.nope' } },
    ]) {
      const response = await rpc(gw, message);
      expect(response.status).toBe(200);
      expect(await json(response), JSON.stringify(message)).toMatchObject({ id: 4, error: { code: -32602 } });
    }
  });

  it('tools/call without arguments runs the tool with {}', async () => {
    const gw = makeHttpGateway();
    const body = await json(await rpc(gw, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pa.whoami' } }));
    expect(body.result.isError).toBe(false);
    expect(body.result.structuredContent.user_id).toBe(A);
  });

  it('a tool failure never leaks beyond code, message and retry_after_s', async () => {
    const gw = makeHttpGateway({ replies: { agent_goal_create: { __error: { code: 'XX000', message: 'relation "secret_table" does not exist' } } } });
    const body = await json(await rpc(gw, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'pa.goals.create', arguments: { text: 't', idempotency_key: 'k' } } }));
    expect(body.result.isError).toBe(true);
    expect(Object.keys(JSON.parse(body.result.content[0].text)).sort()).toEqual(['code', 'message']);
    expect(JSON.stringify(body)).not.toMatch(/secret_table/);
  });

  it('GET and DELETE are 405 with Allow: POST (stateless: no stream to open, no session to end), with or without a token', async () => {
    const gw = makeHttpGateway();
    for (const method of ['GET', 'DELETE', 'PUT', 'PATCH']) {
      for (const headers of [{ authorization: `Bearer ${gw.tokenA}`, accept: 'text/event-stream' }, {}]) {
        const response = await handleMcp(new Request(URL_MCP, { method, headers }), gw.deps);
        expect(response.status, method).toBe(405);
        expect(response.headers.get('allow')).toBe('POST');
      }
    }
    expect(gw.db.calls.rpc).toEqual([]);
  });

  it('a page navigation (Sec-Fetch-Dest: document) is a 404, even for GET', async () => {
    const gw = makeHttpGateway();
    for (const method of ['GET', 'POST']) {
      const response = await handleMcp(new Request(URL_MCP, { method, headers: { 'sec-fetch-dest': 'document', authorization: `Bearer ${gw.tokenA}` } }), gw.deps);
      expect(response.status).toBe(404);
    }
    expect(gw.db.calls.rpc).toEqual([]);
  });

  it('Origin: a foreign one is 403 ORIGIN_FORBIDDEN before anything else; the site origin and an absent Origin are served; no CORS headers either way', async () => {
    const gw = makeHttpGateway();
    for (const origin of ['https://evil.test', 'null', 'http://pa.test']) {
      const response = await rpc(gw, INIT, { headers: { origin } });
      expect(response.status, origin).toBe(403);
      expect((await json(response)).error.data.code).toBe('ORIGIN_FORBIDDEN');
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    // 403 wins over 401: a forbidden origin without a token is still 403 (and the token store is not consulted)
    expect((await rpc(gw, INIT, { token: null, headers: { origin: 'https://evil.test' } })).status).toBe(403);
    expect(gw.db.calls.rpc).toEqual([]);
    const own = await rpc(gw, INIT, { headers: { origin: ORIGIN } });
    expect(own.status).toBe(200);
    expect(own.headers.get('access-control-allow-origin')).toBeNull();
    expect((await rpc(gw, INIT)).status).toBe(200); // no Origin header at all
  });

  it('PA_PUBLIC_ORIGINS replaces the default origins; the defaults apply when it is unset', async () => {
    const gw = makeHttpGateway();
    const other = { ...gw.deps, env: { PA_PUBLIC_ORIGINS: 'https://a.test, https://b.test' } };
    const send = (deps, origin) => handleMcp(new Request(URL_MCP, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.tokenA}`, origin }, body: JSON.stringify(INIT) }), deps);
    expect((await send(other, 'https://b.test')).status).toBe(200);
    expect((await send(other, ORIGIN)).status).toBe(403);
    const defaults = { ...gw.deps, env: {} };
    expect((await send(defaults, 'https://osbornpa.com')).status).toBe(200);
    expect((await send(defaults, 'https://www.osbornpa.com')).status).toBe(200);
    expect((await send(defaults, ORIGIN)).status).toBe(403);
  });

  it('a token in the URL is 401 and is never parsed, even beside a valid Authorization header', async () => {
    const gw = makeHttpGateway();
    const response = await handleMcp(new Request(`${URL_MCP}?token=${gw.tokenA}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.tokenA}` }, body: JSON.stringify(INIT) }), gw.deps);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(WWW);
    const onlyUrl = await handleMcp(new Request(`${URL_MCP}?token=${gw.tokenA}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(INIT) }), gw.deps);
    expect(onlyUrl.status).toBe(401);
    expect(gw.db.calls.rpc).toEqual([]);
  });

  it('MCP-Protocol-Version: 2025-06-18 and absent are served; any other value is 400 UNSUPPORTED_PROTOCOL_VERSION', async () => {
    const gw = makeHttpGateway();
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await rpc(gw, ping, { headers: { 'mcp-protocol-version': '2025-06-18' } })).status).toBe(200);
    expect((await rpc(gw, ping)).status).toBe(200);
    for (const version of ['2025-03-26', '2024-11-05', '2025-11-25', 'garbage']) {
      const response = await rpc(gw, ping, { headers: { 'mcp-protocol-version': version } });
      expect(response.status, version).toBe(400);
      expect((await json(response)).error.data).toMatchObject({ code: 'UNSUPPORTED_PROTOCOL_VERSION', http_status: 400 });
    }
  });

  it('a body over 64 KiB is 413: by declared length, and by counting when the length is absent or false', async () => {
    const gw = makeHttpGateway();
    const huge = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(MAX_BODY_BYTES) } });
    const declared = await rpc(gw, undefined, { raw: huge });
    expect(declared.status).toBe(413);
    expect((await json(declared)).error.data.code).toBe('PAYLOAD_TOO_LARGE');
    const chunk = new TextEncoder().encode('x'.repeat(8192));
    let sent = 0;
    const stream = new ReadableStream({ pull(controller) { if (sent++ < 64) controller.enqueue(chunk); else controller.close(); } });
    const streamed = await handleMcp(new Request(URL_MCP, { method: 'POST', duplex: 'half', body: stream, headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.tokenA}` } }), gw.deps);
    expect(streamed.status).toBe(413);
    const under = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(MAX_BODY_BYTES - 200) } });
    expect((await rpc(gw, undefined, { raw: under })).status).toBe(200);
  });

  it('Content-Type must be application/json (415) and Accept must allow it (406); a charset parameter is fine', async () => {
    const gw = makeHttpGateway();
    expect((await rpc(gw, INIT, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await rpc(gw, INIT, { headers: { 'content-type': null } })).status).toBe(415);
    expect((await rpc(gw, INIT, { headers: { accept: 'text/event-stream' } })).status).toBe(406);
    expect((await rpc(gw, INIT, { headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' } })).status).toBe(200);
  });

  it('401 carries WWW-Authenticate (no resource_metadata) for a missing, malformed, unknown, expired-kind or wrong-kind credential, and for a cookie alone', async () => {
    const gw = makeHttpGateway();
    const clipper = newToken();
    const { hashToken } = await import('../app/api/lib/auth/api-token.js');
    gw.tokens.set(hashToken(clipper), { ok: true, id: '33333333-3333-4333-8333-33333333333c', user_id: A, kind: 'clipper', scopes: [], expires_at: null });
    const cases = [
      { token: null }, { token: 'short' }, { token: newToken() }, { token: clipper },
      { token: null, headers: { cookie: 'sb-access-token=abc; session=1' } },
      { token: null, headers: { authorization: `Basic ${newToken()}` } },
    ];
    for (const options of cases) {
      const response = await rpc(gw, INIT, options);
      expect(response.status, JSON.stringify(Object.keys(options.headers ?? {}))).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(WWW);
      expect(response.headers.get('www-authenticate')).not.toMatch(/resource_metadata/);
      expect((await json(response)).error.data).toMatchObject({ code: 'UNAUTHORIZED', http_status: 401 });
    }
  });

  it('authentication precedes body handling: a bad token with a broken body is 401, not 400', async () => {
    const gw = makeHttpGateway();
    expect((await rpc(gw, undefined, { token: newToken(), raw: '{broken' })).status).toBe(401);
    expect((await rpc(gw, undefined, { token: null, headers: { 'content-type': 'text/plain' }, raw: 'x' })).status).toBe(401);
  });

  it('an unavailable token store is 503, not a verdict on the credential', async () => {
    const gw = makeHttpGateway({ replies: { resolve_api_token: { __error: { code: '57014', message: 'timeout' } } } });
    const response = await rpc(gw, INIT);
    expect(response.status).toBe(503);
    expect(response.headers.get('www-authenticate')).toBeNull();
  });

  it('every response is JSON (or empty), uncacheable, nosniff and free of CORS headers', async () => {
    const gw = makeHttpGateway();
    const responses = [await rpc(gw, INIT), await rpc(gw, { jsonrpc: '2.0', method: 'notifications/initialized' }), await rpc(gw, INIT, { token: null }),
      await rpc(gw, [INIT]), await handleMcp(new Request(URL_MCP), gw.deps)];
    for (const response of responses) {
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect([...response.headers.keys()].filter(key => key.startsWith('access-control-'))).toEqual([]);
      expect(response.headers.get('mcp-session-id')).toBeNull();
      if (response.status !== 202 && response.status !== 405) expect(response.headers.get('content-type')).toBe('application/json');
    }
  });

  it('phase 1 publishes no OAuth discovery: no oauth-protected-resource / authorization-server route exists', () => {
    const found = [];
    const walk = dir => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (/oauth-(protected-resource|authorization-server)|openid-configuration/.test(entry)) found.push(full);
        if (statSync(full).isDirectory() && entry !== 'node_modules') walk(full);
      }
    };
    walk(new URL('../app', import.meta.url).pathname);
    expect(found).toEqual([]);
  });
});
