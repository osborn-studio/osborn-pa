// Agent gateway G-c: the Next route modules bind the handlers (spec §2, §4.4). Only HTTP methods and Next's route config may be
// exported; the behaviour is tested against the handlers in agent-gateway-{mcp,rest,transport}.test.js. These requests carry no
// credential, so no database is configured or touched.
import { describe, expect, it } from 'vitest';
import vercel from '../vercel.json';
import * as mcpRoute from '../app/api/mcp/route.js';
import * as toolRoute from '../app/api/agent/v1/[tool]/route.js';
import * as openapiRoute from '../app/api/agent/v1/openapi.json/route.js';

const ALLOWED_EXPORTS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'dynamic', 'maxDuration', 'runtime', 'revalidate']);

describe('route modules', () => {
  it('pins only MCP to Tokyo', () => {
    expect(vercel.regions).toBeUndefined();
    expect(vercel.functions).toEqual({ 'app/api/mcp/route.js': { regions: ['hnd1'] } });
  });
  it('export only HTTP methods and route config (Next rejects anything else at build time)', () => {
    for (const route of [mcpRoute, toolRoute, openapiRoute]) expect(Object.keys(route).filter(name => !ALLOWED_EXPORTS.has(name))).toEqual([]);
  });
  it('/api/mcp binds POST, GET and DELETE; /api/agent/v1/[tool] binds POST; openapi.json binds GET', () => {
    expect(Object.keys(mcpRoute).filter(name => typeof mcpRoute[name] === 'function').sort()).toEqual(['DELETE', 'GET', 'POST']);
    expect(Object.keys(toolRoute).filter(name => typeof toolRoute[name] === 'function')).toEqual(['POST']);
    expect(Object.keys(openapiRoute).filter(name => typeof openapiRoute[name] === 'function')).toEqual(['GET']);
  });
  it('/api/mcp: GET and DELETE are 405, an unauthenticated POST is 401 with WWW-Authenticate', async () => {
    for (const method of ['GET', 'DELETE']) {
      const response = await mcpRoute[method](new Request('http://localhost/api/mcp', { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
    const post = await mcpRoute.POST(new Request('http://localhost/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(post.status).toBe(401);
    expect(post.headers.get('www-authenticate')).toBe('Bearer realm="osborn-pa", error="invalid_token"');
  });
  it('/api/agent/v1/[tool]: reads the dotted name from the params promise; unauthenticated is 401', async () => {
    const response = await toolRoute.POST(new Request('http://localhost/api/agent/v1/pa.whoami', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), { params: Promise.resolve({ tool: 'pa.whoami' }) });
    expect(response.status).toBe(401);
  });
  it('/api/agent/v1/openapi.json: public, 200, cacheable for five minutes, no credential read', async () => {
    const response = openapiRoute.GET(new Request('http://localhost/api/agent/v1/openapi.json', { headers: { 'sec-fetch-dest': 'document' } }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const doc = JSON.parse(await response.text());
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/pa.whoami');
    expect(doc.servers[0].url).toBe('https://osbornpa.com/api/agent/v1');
  });
});
