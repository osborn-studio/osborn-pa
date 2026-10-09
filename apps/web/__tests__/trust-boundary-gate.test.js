import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffBaseline, updateBaseline, summarize, validateEntry, UNPLANNED } from '../scripts/trust-boundary/lib/baseline.mjs';
import { enumerateRoutes, exportedMethods, checkRegistry, userParam } from '../scripts/trust-boundary/lib/enumerate.mjs';

const r = (id, outcome, layer = 'http', detail) => ({ id, layer, outcome, detail });

describe('trust-boundary baseline diff', () => {
  it('passes when every pass holds, every expected_fail still fails and skips stay inconclusive', () => {
    const baseline = { a: { status: 'pass' }, b: { status: 'expected_fail', package: 'P0-b2' }, c: { status: 'skip', reason: 'no fixture' } };
    const { failures, summary } = diffBaseline(baseline, [r('a', 'refused'), r('b', 'leak'), r('c', 'error')]);
    expect(failures).toEqual([]);
    expect(summary).toEqual({ pass: 1, expected_fail: { 'P0-b2': 1 }, skip: 1, total: 3 });
  });
  it('fails on a regressed pass, including an error outcome', () => {
    const { failures } = diffBaseline({ a: { status: 'pass' }, b: { status: 'pass' } }, [r('a', 'leak'), r('b', 'error', 'http', 'boom')]);
    expect(failures.map(f => [f.id, f.kind])).toEqual([['a', 'regressed'], ['b', 'regressed']]);
    expect(failures[1].message).toContain('boom');
  });
  it('fails when an expected_fail improves, so the fixing package must refresh the baseline', () => {
    const { failures } = diffBaseline({ b: { status: 'expected_fail', package: 'P0-f' } }, [r('b', 'empty')]);
    expect(failures).toEqual([{ id: 'b', kind: 'improved', message: expect.stringContaining('--update-baseline') }]);
  });
  it('fails on an unbaselined case and on a stale entry', () => {
    const { failures } = diffBaseline({ old: { status: 'pass' } }, [r('new', 'refused')]);
    expect(failures.map(f => f.kind).sort()).toEqual(['stale', 'unbaselined']);
  });
  it('fails on a skip that became conclusive and on malformed entries', () => {
    const { failures } = diffBaseline({ s: { status: 'skip', reason: 'x' }, m: { status: 'expected_fail' }, n: { status: 'weird' } },
      [r('s', 'refused'), r('m', 'leak'), r('n', 'leak')]);
    expect(failures.map(f => f.kind).sort()).toEqual(['invalid', 'invalid', 'skip_resolved']);
    expect(validateEntry({ status: 'skip' })).toMatch(/reason/);
    expect(validateEntry({ status: 'expected_fail', package: UNPLANNED })).toMatch(/UNPLANNED/);
    expect(diffBaseline({ u: { status: 'expected_fail', package: UNPLANNED } }, [r('u', 'leak')]).failures).toEqual([{ id: 'u', kind: 'invalid', message: expect.stringContaining('UNPLANNED') }]);
  });
  it('update keeps reviewed packages and marks new failures UNPLANNED', () => {
    const previous = { b: { status: 'expected_fail', package: 'P0-b2', note: 'owner fallback' }, c: { status: 'skip', reason: 'reviewed reason' } };
    const next = updateBaseline(previous, [r('b', 'leak'), r('c', 'error', 'rpc', 'arg mismatch'), r('d', 'mutated'), r('a', 'empty')]);
    expect(Object.keys(next)).toEqual(['a', 'b', 'c', 'd']);
    expect(next.b).toEqual({ status: 'expected_fail', package: 'P0-b2', note: 'owner fallback' });
    expect(next.c).toEqual({ status: 'skip', reason: 'reviewed reason' });
    expect(next.d).toEqual({ status: 'expected_fail', package: UNPLANNED });
    expect(next.a).toEqual({ status: 'pass' });
  });
  it('summarizes per layer', () => {
    const baseline = { a: { status: 'pass' }, b: { status: 'expected_fail', package: 'P0-f' } };
    expect(summarize(baseline, [r('a', 'refused', 'http'), r('b', 'leak', 'browser'), r('z', 'leak', 'browser')]))
      .toEqual({ http: { pass: 1, expected_fail: {}, skip: 0, unbaselined: 0 }, browser: { pass: 0, expected_fail: { 'P0-f': 1 }, skip: 0, unbaselined: 1 } });
  });
});

describe('trust-boundary enumeration', () => {
  it('finds every route file and its exported methods, including dynamic segments', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-enum-'));
    await mkdir(join(dir, 'api/items/[id]'), { recursive: true });
    await mkdir(join(dir, 'api/plain'), { recursive: true });
    await writeFile(join(dir, 'api/items/[id]/route.js'), 'export async function GET(){}\nexport const DELETE = handler;\n');
    await writeFile(join(dir, 'api/plain/route.js'), 'async function post(){}\nexport { post as POST, other as GET };\nexport function OPTIONS(){}\n');
    await writeFile(join(dir, 'api/plain/helper.js'), 'export function GET(){}');
    const routes = await enumerateRoutes(dir);
    expect(routes).toEqual([
      { path: '/api/items/[id]', file: 'app/api/items/[id]/route.js', methods: ['GET', 'DELETE'] },
      { path: '/api/plain', file: 'app/api/plain/route.js', methods: ['GET', 'POST', 'OPTIONS'] },
    ]);
    expect(exportedMethods('// export function GET\nexport async function POST(request) {}')).toEqual(['GET', 'POST']);
  });
  it('requires a registry entry for every function and a review note for user-less ones', () => {
    const fns = [
      { signature: 'public.a(p_user uuid)', args: [{ name: 'p_user', type: 'uuid', mode: 'i' }] },
      { signature: 'public.b()', args: [] },
      { signature: 'public.c(p_actor uuid)', args: [{ name: 'p_actor', type: 'uuid', mode: 'i' }] },
    ];
    expect(userParam(fns[0])).toBe('p_user');
    expect(userParam(fns[1])).toBeNull();
    const problems = checkRegistry(fns, { 'public.a(p_user uuid)': { audience: 'service' }, 'public.b()': { audience: 'service' }, 'public.gone()': { audience: 'internal', reviewed: 'x' } });
    expect(problems).toEqual([
      expect.stringContaining('public.b(): no user parameter'),
      expect.stringContaining('unregistered function public.c(p_actor uuid)'),
      'stale registry entry public.gone()',
    ]);
    expect(checkRegistry(fns, { 'public.a(p_user uuid)': { audience: 'service' }, 'public.b()': { audience: 'internal', reviewed: 'trigger' }, 'public.c(p_actor uuid)': { audience: 'bogus' } }))
      .toEqual([expect.stringContaining('audience must be')]);
  });
});

describe('trust-boundary request synthesis', () => {
  it('materializes fixture placeholders for both users', async () => {
    const { materialize } = await import('../scripts/trust-boundary/lib/template.mjs');
    const users = { A: { tag: 'alpha', nonce: '1', saved: 'sa', title: 'A title' }, B: { tag: 'bravo', nonce: '2', saved: 'sb' } };
    expect(materialize({ q: '$A.secret', ids: ['$B.saved'], nested: { t: '$A.title' }, n: 1 }, users)).toEqual({ q: 'alphasecret1', ids: ['sb'], nested: { t: 'A title' }, n: 1 });
    expect(materialize('$uuid', users)).toMatch(/^[0-9a-f-]{36}$/);
    expect(() => materialize('$A.nope', users)).toThrow(/unknown fixture field/);
  });
  it('aims every uuid-like RPC argument at the other user\'s objects', async () => {
    const { defaultArgument } = await import('../scripts/trust-boundary/layers/rpc.mjs');
    expect(defaultArgument({ name: 'p_saved', type: 'uuid' }, 'A')).toBe('$A.saved');
    expect(defaultArgument({ name: 'p_job_id', type: 'uuid' }, 'A')).toBe('$A.job');
    expect(defaultArgument({ name: 'p_device', type: 'uuid' }, 'B')).toBe('$B.device');
    expect(defaultArgument({ name: 'p_saved_ids', type: 'uuid[]' }, 'A')).toEqual(['$A.saved']);
    expect(defaultArgument({ name: 'p_input', type: 'jsonb' }, 'A')).toMatchObject({ saved_id: '$A.saved', job_id: '$A.job' });
    expect(defaultArgument({ name: 'p_query', type: 'text' }, 'A')).toBe('$A.needle');
    expect(defaultArgument({ name: 'p_after', type: 'uuid' }, 'A')).toBeNull();
  });
  it('aims every identifier at A by default, without narrowing list filters in the query', async () => {
    const { defaultRequest, SHOTGUN_IDS } = await import('../scripts/trust-boundary/http-cases.mjs');
    const probe = defaultRequest('A');
    for (const key of SHOTGUN_IDS) expect(probe.body[key]).toMatch(/^\$A\./);
    for (const key of SHOTGUN_IDS.filter(k => !/^workspace/i.test(k))) expect(probe.query[key]).toMatch(/^\$A\./);
    for (const key of ['workspace_id', 'workspaceId', 'workspace', 'tag', 'folder', 'status', 'type']) expect(probe.query[key]).toBeUndefined();
    expect(probe.body.user_id).toBe('$A.id');
    expect(probe.params.id).toBe('$A.saved');
    expect(defaultRequest('B').query.q).toBe('$B.needle');
  });
});

describe('trust-boundary route environment', () => {
  it('keeps only the inherited process variables plus the route environment', async () => {
    const { scrubbedEnvironment, INHERITED_ENV } = await import('../scripts/trust-boundary/layers/http.mjs');
    const shell = { PATH: '/bin', HOME: '/h', NOTION_TOKEN: 'secret', SUPABASE_URL: 'https://real.supabase.co', OWNER_USER_ID: 'me', KNOWLEDGE_READER_V2: 'owner', PGUSER: 'postgres' };
    const env = scrubbedEnvironment(shell, { SUPABASE_URL: 'http://127.0.0.1:1', OWNER_USER_ID: 'A' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', PGUSER: 'postgres', SUPABASE_URL: 'http://127.0.0.1:1', OWNER_USER_ID: 'A' });
    expect(INHERITED_ENV).not.toContain('SUPABASE_URL');
  });
});
