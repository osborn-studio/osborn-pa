// A local Supabase stand-in: the real PostgREST binary on the disposable database behind a tiny
// proxy that adds the /rest/v1 prefix supabase-js uses and a synthetic GoTrue (/auth/v1) that
// signs and verifies HS256 JWTs exactly like the platform: {role, sub, email, aud, exp}.
// Nothing here reaches a remote host; the JWT secret is generated per run.
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PG_HOST, PG_PORT, pgUser } from './pg.mjs';

const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function createJwt(secret) {
  const sign = input => createHmac('sha256', secret).update(input).digest('base64url');
  return {
    mint(claims, ttlSeconds = 3600) {
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ iss: 'synthetic', iat: now, exp: now + ttlSeconds, ...claims });
      return `${head}.${body}.${sign(`${head}.${body}`)}`;
    },
    verify(token) {
      const parts = String(token || '').split('.');
      if (parts.length !== 3) return null;
      const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`)), given = Buffer.from(parts[2]);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        return claims.exp && claims.exp < Math.floor(Date.now() / 1000) ? null : claims;
      } catch { return null; }
    },
  };
}

const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });

async function freePort() {
  const probe = createServer(); const port = await listen(probe); await new Promise(r => probe.close(r)); return port;
}

async function waitReady(url, child, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    if (child.exitCode !== null) throw new Error(`postgrest exited with ${child.exitCode}`);
    try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('postgrest did not become ready');
}

/**
 * Start PostgREST + proxy for `database`. `users` maps email → { id, password } for the synthetic
 * password grant used by the browser layer. Returns { url, anonKey, serviceKey, jwt, userToken(id, email), stop }.
 */
export async function startLocalSupabase({ database, users = new Map(), log = () => {} }) {
  const secret = randomBytes(32).toString('hex');
  const jwt = createJwt(secret);
  const anonKey = jwt.mint({ role: 'anon' }, 86400), serviceKey = jwt.mint({ role: 'service_role' }, 86400);
  const userToken = (id, email) => jwt.mint({ role: 'authenticated', sub: id, email, aud: 'authenticated' }, 86400);
  const dir = mkdtempSync(join(tmpdir(), 'pa-trust-boundary-pgrst-'));
  const pgrstPort = await freePort();
  const config = join(dir, 'postgrest.conf');
  writeFileSync(config, [
    `db-uri = "postgres://${pgUser()}@${PG_HOST}:${PG_PORT}/${database}"`,
    'db-schemas = "public"', 'db-anon-role = "anon"', `jwt-secret = "${secret}"`,
    'server-host = "127.0.0.1"', `server-port = ${pgrstPort}`, 'log-level = "error"', 'db-pool = 4', 'db-extra-search-path = "public"',
    // Production sets this on the authenticator role (P6-a migration): the account being erased gets HTTP 410.
    'db-pre-request = "public.account_deletion_request_guard"',
  ].join('\n') + '\n');
  // PostgREST reads PGRST_* (and libpq PG*) from its environment and would prefer them over the config file:
  // the child gets only what it needs, so no inherited variable can point it anywhere but the disposable database.
  const childEnv = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME || '/', PGCONNECT_TIMEOUT: '5', PGPASSFILE: `/tmp/${database}.no-pgpass`, ...(process.env.PGPASSWORD ? { PGPASSWORD: process.env.PGPASSWORD } : {}) };
  const child = spawn(process.env.POSTGREST_BIN || 'postgrest', [config], { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
  child.stdout.on('data', chunk => log(String(chunk))); child.stderr.on('data', chunk => log(String(chunk)));
  const sessions = new Map(); // refresh_token → user id
  // Like GoTrue: a deleted or banned account cannot use its access token (P6-a bans and deletes on erase).
  const authState = id => {
    if (!/^[0-9a-f-]{36}$/.test(String(id))) return 'missing';
    const out = execFileSync('psql', ['-X', '-w', '-qAt', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', database,
      '-c', `select case when banned_until is not null and banned_until > now() then 'banned' else 'ok' end from auth.users where id = '${id}'`],
      { encoding: 'utf8', env: childEnv }).trim();
    return out || 'missing';
  };
  const gotrueUser = (id, email) => ({ id, aud: 'authenticated', role: 'authenticated', email, email_confirmed_at: '2026-01-01T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', identities: [] });
  const session = (id, email) => {
    const refresh = randomBytes(16).toString('hex'); sessions.set(refresh, id);
    return { access_token: userToken(id, email), token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: refresh, user: gotrueUser(id, email) };
  };
  const proxy = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      // The browser layer talks to this origin from the fixture page's origin.
      const cors = { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-headers': req.headers['access-control-request-headers'] || 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, prefer, range',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range, x-supabase-api-version', 'access-control-allow-credentials': 'true' };
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      const send = (status, payload) => { res.writeHead(status, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(payload)); };
      if (url.pathname.startsWith('/rest/v1/')) {
        const upstream = httpRequest({ host: '127.0.0.1', port: pgrstPort, method: req.method, path: url.pathname.slice('/rest/v1'.length) + url.search, headers: { ...req.headers, host: '127.0.0.1' } }, up => {
          res.writeHead(up.statusCode, { ...up.headers, ...cors }); up.pipe(res);
        });
        upstream.on('error', error => send(502, { message: error.message }));
        upstream.end(body);
        return;
      }
      if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
        const claims = jwt.verify((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
        if (!claims?.sub) return send(401, { code: 401, msg: 'invalid JWT' });
        const state = authState(claims.sub);
        if (state === 'banned') return send(403, { code: 403, error_code: 'user_banned', msg: 'User is banned' });
        if (state === 'missing') return send(403, { code: 403, error_code: 'user_not_found', msg: 'User from sub claim in JWT does not exist' });
        return send(200, gotrueUser(claims.sub, claims.email));
      }
      if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
        let input = {}; try { input = JSON.parse(body.toString('utf8') || '{}'); } catch { /* empty */ }
        if (url.searchParams.get('grant_type') === 'password') {
          const user = users.get(input.email);
          return user && user.password === input.password ? send(200, session(user.id, input.email)) : send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        }
        if (url.searchParams.get('grant_type') === 'refresh_token') {
          const id = sessions.get(input.refresh_token);
          const user = [...users.entries()].find(([, u]) => u.id === id);
          return user ? send(200, session(id, user[0])) : send(400, { error: 'invalid_grant' });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }
      if (url.pathname === '/auth/v1/logout') { res.writeHead(204); return res.end(); }
      if (url.pathname === '/auth/v1/health') return send(200, { name: 'synthetic-gotrue' });
      send(404, { message: `synthetic supabase: no route for ${req.method} ${url.pathname}` });
    });
  });
  const port = await listen(proxy);
  const url = `http://127.0.0.1:${port}`;
  try { await waitReady(`http://127.0.0.1:${pgrstPort}/`, child); }
  catch (error) { child.kill(); proxy.close(); rmSync(dir, { recursive: true, force: true }); throw error; }
  return {
    url, anonKey, serviceKey, jwt, userToken, port,
    async stop() { child.kill(); await new Promise(r => proxy.close(r)); rmSync(dir, { recursive: true, force: true }); },
  };
}
