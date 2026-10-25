// Agent gateway G-c: the guards both HTTP faces share (transport.js), tested once (spec §3.4). The faces' own tests assert that
// each face actually applies them in this order.
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PUBLIC_ORIGINS, MAX_BODY_BYTES, REFUSALS, acceptsJson, allowedOrigins, authenticate, checkMediaTypes, checkProtocolHeader, methodNotAllowed,
  parseJson, preflight, readBody, refuse,
} from '../app/api/lib/agent-gateway/transport.js';
import { A, TOKEN_A, makeDb, newToken } from './helpers/agent-gateway-fixtures.js';

const req = (url = 'https://pa.test/api/mcp', { method = 'POST', headers = {}, body } = {}) => new Request(url, { method, headers, body });
const env = { PA_PUBLIC_ORIGINS: 'https://pa.test' };
const body = async response => JSON.parse(await response.text());

describe('allowedOrigins', () => {
  it('defaults to the two public hosts', () => {
    expect(allowedOrigins({})).toEqual([...DEFAULT_PUBLIC_ORIGINS]);
    expect(allowedOrigins({ PA_PUBLIC_ORIGINS: '  ' })).toEqual([...DEFAULT_PUBLIC_ORIGINS]);
  });
  it('parses a comma/space separated list, normalises to origins and drops junk and non-http schemes', () => {
    expect(allowedOrigins({ PA_PUBLIC_ORIGINS: 'https://a.test/, https://b.test:8443/path  javascript:alert(1),not a url,ftp://c.test,https://a.test' }))
      .toEqual(['https://a.test', 'https://b.test:8443']);
  });
  it('an env value with no valid entry falls back to the defaults, never to "anything"', () => {
    expect(allowedOrigins({ PA_PUBLIC_ORIGINS: 'nonsense' })).toEqual([...DEFAULT_PUBLIC_ORIGINS]);
  });
});

describe('preflight', () => {
  for (const face of ['mcp', 'rest']) {
    it(`${face}: no Origin header passes (CLI, desktop app, server to server)`, () => expect(preflight(req(), face, { env })).toBeNull());
    it(`${face}: an allowed Origin passes`, () => expect(preflight(req(undefined, { headers: { origin: 'https://pa.test' } }), face, { env })).toBeNull());
    it(`${face}: any other Origin (including null and a look-alike) is 403 ORIGIN_FORBIDDEN`, async () => {
      for (const origin of ['https://evil.test', 'null', 'https://pa.test.evil.test', 'http://pa.test', 'https://pa.test:444']) {
        const response = preflight(req(undefined, { headers: { origin } }), face, { env });
        expect(response.status, origin).toBe(403);
        const payload = await body(response);
        expect(JSON.stringify(payload)).toContain('ORIGIN_FORBIDDEN');
      }
    });
    it(`${face}: Sec-Fetch-Dest: document is a 404, before the Origin rule`, () => {
      expect(preflight(req(undefined, { headers: { 'sec-fetch-dest': 'document', origin: 'https://evil.test' } }), face, { env }).status).toBe(404);
      expect(preflight(req(undefined, { headers: { 'sec-fetch-dest': 'empty' } }), face, { env })).toBeNull();
    });
    it(`${face}: a token in the URL is 401 with WWW-Authenticate, whatever else is there`, () => {
      for (const url of ['https://pa.test/api/mcp?token=abc', 'https://pa.test/api/mcp?x=1&Token=abc', 'https://pa.test/api/mcp?access_token=abc']) {
        const response = preflight(req(url, { headers: { authorization: `Bearer ${newToken()}` } }), face, { env });
        expect(response.status, url).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer realm="osborn-pa", error="invalid_token"');
      }
      expect(preflight(req('https://pa.test/api/mcp?tokens=1&other=2'), face, { env })).toBeNull();
    });
  }
  it('the document rule can be skipped (the public OpenAPI file) but the other rules stay', () => {
    expect(preflight(req(undefined, { headers: { 'sec-fetch-dest': 'document' } }), 'rest', { env, documentGuard: false })).toBeNull();
    expect(preflight(req(undefined, { headers: { origin: 'https://evil.test' } }), 'rest', { env, documentGuard: false }).status).toBe(403);
  });
  it('never sends a CORS header, on success paths or refusals', async () => {
    for (const response of [preflight(req(undefined, { headers: { origin: 'https://evil.test' } }), 'mcp', { env }), methodNotAllowed('rest', 'POST'), refuse('rest', REFUSALS.TOO_LARGE)]) {
      expect([...response.headers.keys()].filter(key => key.startsWith('access-control-'))).toEqual([]);
    }
  });
});

describe('refuse', () => {
  it('mcp: a JSON-RPC error with the stable code and HTTP status in data', async () => {
    const response = refuse('mcp', { status: 429, code: 'RATE_LIMITED', message: 'slow down', retry_after_s: 9 });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('9');
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await body(response)).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'slow down', data: { code: 'RATE_LIMITED', http_status: 429, retry_after_s: 9 } } });
  });
  it('rest: { error: { code, message } }', async () => {
    expect(await body(refuse('rest', { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'big' }))).toEqual({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'big' } });
  });
  it('405 carries Allow', () => expect(methodNotAllowed('mcp', 'POST').headers.get('allow')).toBe('POST'));
});

describe('media types', () => {
  const check = headers => checkMediaTypes(req(undefined, { headers }), 'rest');
  it('Content-Type must be application/json (parameters allowed), else 415', () => {
    expect(check({ 'content-type': 'application/json' })).toBeNull();
    expect(check({ 'content-type': 'Application/JSON; charset=utf-8' })).toBeNull();
    for (const type of ['text/plain', 'application/jsonx', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      expect(check({ 'content-type': type }).status, type).toBe(415);
    }
    expect(check({}).status).toBe(415);
  });
  it('Accept must allow application/json, else 406', () => {
    const json = { 'content-type': 'application/json' };
    for (const accept of ['application/json', 'application/json, text/event-stream', 'text/event-stream, application/json;q=0.5', 'application/*', '*/*', '*/*;q=0.8']) {
      expect(check({ ...json, accept }), accept).toBeNull();
    }
    expect(check(json)).toBeNull(); // no Accept header: anything is acceptable (RFC 9110)
    for (const accept of ['text/event-stream', 'text/html', 'application/json;q=0', 'application/xml, text/plain']) {
      expect(check({ ...json, accept }).status, accept).toBe(406);
    }
  });
  it('acceptsJson ignores malformed q and unrelated parameters', () => {
    expect(acceptsJson('application/json;charset=utf-8')).toBe(true);
    expect(acceptsJson('')).toBe(false);
  });
});

describe('MCP-Protocol-Version', () => {
  const check = value => checkProtocolHeader(req(undefined, { headers: value === undefined ? {} : { 'mcp-protocol-version': value } }), 'mcp');
  it('2025-06-18 or absent pass; anything else is 400 UNSUPPORTED_PROTOCOL_VERSION', async () => {
    expect(check(undefined)).toBeNull();
    expect(check('2025-06-18')).toBeNull();
    for (const version of ['2025-03-26', '2024-11-05', '2025-11-25', 'latest', '']) {
      const response = check(version);
      expect(response.status, version).toBe(400);
      expect((await body(response)).error.data.code).toBe('UNSUPPORTED_PROTOCOL_VERSION');
    }
  });
});

describe('readBody', () => {
  const streamOf = (...chunks) => new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });
  const post = init => new Request('https://pa.test/api/mcp', { method: 'POST', duplex: 'half', ...init });
  it('reads a small body and an absent one', async () => {
    expect(await readBody(post({ body: '{"a":1}' }), 'rest')).toEqual({ text: '{"a":1}' });
    expect(await readBody(new Request('https://pa.test/x', { method: 'POST' }), 'rest')).toEqual({ text: '' });
  });
  it('accepts exactly the limit and refuses one byte more (413)', async () => {
    expect((await readBody(post({ body: 'x'.repeat(MAX_BODY_BYTES) }), 'rest')).text.length).toBe(MAX_BODY_BYTES);
    const over = await readBody(post({ body: 'x'.repeat(MAX_BODY_BYTES + 1) }), 'rest');
    expect(over.response.status).toBe(413);
  });
  it('trusts the declared length only to refuse early, and counts the stream otherwise (a lying or chunked sender)', async () => {
    const declared = await readBody(post({ body: 'x', headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }), 'rest');
    expect(declared.response.status).toBe(413);
    const declaredOk = await readBody(post({ body: 'x', headers: { 'content-length': String(MAX_BODY_BYTES) } }), 'rest');
    expect(declaredOk.text).toBe('x');
    const chunk = new Uint8Array(16 * 1024).fill(97);
    const cancelled = vi.fn();
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel: cancelled });
    const result = await readBody(post({ body: stream }), 'rest');
    expect(result.response.status).toBe(413);
    expect(cancelled).toHaveBeenCalled();
  });
  it('invalid UTF-8 is a 400 parse error, not a decoded guess', async () => {
    const result = await readBody(post({ body: streamOf(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])) }), 'mcp');
    expect(result.response.status).toBe(400);
    expect((await body(result.response)).error.code).toBe(-32700);
  });
});

describe('parseJson', () => {
  it('parses, or answers 400 -32700 on the mcp face', async () => {
    expect(parseJson('{"a":[1]}', 'mcp')).toEqual({ value: { a: [1] } });
    const bad = parseJson('{oops', 'mcp');
    expect(bad.response.status).toBe(400);
    expect((await body(bad.response)).error.code).toBe(-32700);
  });
});

describe('authenticate', () => {
  const live = { ok: true, id: TOKEN_A, user_id: A, kind: 'agent', scopes: ['life:read'], expires_at: '2030-01-01T00:00:00Z' };
  const run = async (headers, reply = live, face = 'mcp') => authenticate(req(undefined, { headers }), face, { getDb: () => makeDb({ resolve_api_token: reply }), now: () => new Date('2026-10-23T03:00:00Z') });
  it('a live agent token yields the principal', async () => {
    const result = await run({ authorization: `Bearer ${newToken()}` });
    expect(result.principal).toMatchObject({ ok: true, userId: A, tokenId: TOKEN_A, scopes: ['life:read'] });
  });
  it('anything else is 401 + WWW-Authenticate, and a database failure is 503 with Retry-After', async () => {
    for (const headers of [{}, { authorization: 'Bearer short' }, { cookie: 'sb=1' }]) {
      const result = await run(headers);
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get('www-authenticate')).toBe('Bearer realm="osborn-pa", error="invalid_token"');
    }
    expect((await run({ authorization: `Bearer ${newToken()}` }, { ok: false, code: 'NOT_FOUND' })).response.status).toBe(401);
    expect((await run({ authorization: `Bearer ${newToken()}` }, { ok: true, id: TOKEN_A, user_id: A, kind: 'clipper', scopes: [] })).response.status).toBe(401);
    const unavailable = await run({ authorization: `Bearer ${newToken()}` }, { __error: { code: '57014', message: 'timeout' } }, 'rest');
    expect(unavailable.response.status).toBe(503);
    expect(unavailable.response.headers.get('retry-after')).toBe('1');
    expect((await body(unavailable.response)).error.code).toBe('TEMPORARILY_UNAVAILABLE');
  });
});
