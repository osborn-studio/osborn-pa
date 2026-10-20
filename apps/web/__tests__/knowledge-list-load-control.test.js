import { describe, it, expect, vi, beforeEach } from 'vitest';
// Ranked search RPC not deployed here: the title-match path (and its count cache) is under test.
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: vi.fn(), getServiceSupabase: () => ({ rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) }), applyReadScope: (q,s) => s.scopeReads ? q.eq('user_id', s.userId) : q }));
// P0-b2: the list is behind authenticatedUser + knowledge_reader; the grant check is route-auth's own
// test (route-auth.test.js), so here every resolved user holds every grant.
vi.mock('../app/api/lib/auth/route-auth.js', async () => {
  const { resolveAuthorizedUser } = await import('../app/api/lib/auth/resolve-user.js');
  return {
    authenticatedUser: async (request) => {
      const { userId } = await resolveAuthorizedUser(request);
      return userId ? { ok: true, userId } : { ok: false, status: 401, body: { error: 'Unauthorized' } };
    },
    authFailure: (result) => Response.json(result.body, { status: result.status }),
    userHasFeature: async () => true,
  };
});
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn(), buildScope: ({userId}) => ({ userId, scopeReads: true }) }));
vi.mock('../app/api/lib/knowledge/workspace-store.js', () => ({ workspaceSavedUrlIds: vi.fn() }));
import { getSupabase } from '../app/api/lib/knowledge/supabase.js';
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
import { workspaceSavedUrlIds } from '../app/api/lib/knowledge/workspace-store.js';
let GET, calls, rows, failCount;
function db() {
  return { from: () => ({ select: (cols, opts = {}) => {
    const filters = []; let sliced = false;
    const b = { eq: (k,v) => { filters.push(r => r[k] === v); return b; },
      in: (k,v) => { filters.push(r => v.includes(r[k])); return b; },
      is: (k,v) => { filters.push(r => r[k] == v); return b; }, not: (k,op,v) => { filters.push(r => !(r[k] == v)); return b; }, like: () => b, contains: () => b, ilike: () => b,
      abortSignal: () => b, order: () => b, range: () => { sliced = true; return b; }, limit: () => b,
      then: resolve => {
        calls.push({ cols, opts, sliced });
        const selected = rows.filter(r => filters.every(f => f(r)));
        resolve({ data: opts.head ? null : selected, count: opts.count ? selected.length : null,
          error: opts.count && failCount ? { code:'timeout' } : null });
      } };
    return b;
  } }) };
}
const request = (qs='') => GET(new Request(`http://localhost/api/knowledge-list?${qs}`));
beforeEach(async () => {
  vi.resetModules(); calls = []; failCount = false;
  rows = [{ id:'a', user_id:'alice', tags:['private-a'], obsidian_path:'a/n.md', action_state:'pending' },
    { id:'b', user_id:'bob', tags:['private-b'], obsidian_path:'b/n.md', action_state:'pending' }];
  resolveAuthorizedUser.mockResolvedValue({ userId:'alice' });
  workspaceSavedUrlIds.mockResolvedValue({ member:true, savedUrlIds:['a','b'] });
  getSupabase.mockReturnValue(db());
  ({ GET } = await import('../app/api/knowledge-list/route.js'));
});
describe('list load control integration', () => {
  it('keeps articles fresh while reusing counts and facets across pages', async () => {
    await request(); const counts = calls.filter(c => c.opts.count).length;
    rows[0].read_at = '2026-09-25';
    const response = await request('page=2'); const body = await response.json();
    expect(body.articles[0].read_at).toBe('2026-09-25');
    expect(calls.filter(c => c.opts.count)).toHaveLength(counts);
    expect(calls.filter(c => c.cols === 'tags, obsidian_path')).toHaveLength(1);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it('isolates principals and revalidates workspace revocation before cache reuse', async () => {
    const alice = await (await request()).json(); expect(alice.filters.tags).toEqual(['private-a']);
    resolveAuthorizedUser.mockResolvedValue({ userId:'bob' });
    const bob = await (await request()).json(); expect(bob.filters.tags).toEqual(['private-b']);
    expect((await (await request('workspace=w')).json()).total).toBe(2);
    workspaceSavedUrlIds.mockResolvedValue({ member:false, savedUrlIds:[] });
    const revoked = await (await request('workspace=w')).json();
    expect(revoked.total).toBe(0); expect(revoked.filters.tags).toEqual([]);
  });
  it('does not turn a failed count into zero or retain the failed result', async () => {
    failCount = true; expect((await request()).status).toBe(500);
    failCount = false; expect((await (await request()).json()).total).toBe(1);
  });
  it('a burst of identical requests issues one count and one facet scan; a burst during failure fails together and recovers', async () => {
    const burst = await Promise.all(Array.from({ length: 5 }, () => request()));
    expect(burst.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(calls.filter(c => c.opts.count).length).toBe(2); // exact total + pending-review count, once each
    expect(calls.filter(c => c.cols === 'tags, obsidian_path')).toHaveLength(1);
    expect(calls.filter(c => c.sliced && c.cols !== 'tags, obsidian_path')).toHaveLength(5); // article rows stay per-request
    calls = []; failCount = true;
    const failing = await Promise.all(Array.from({ length: 3 }, () => request('status=unread')));
    expect(failing.map(r => r.status)).toEqual([500, 500, 500]);
    expect(calls.filter(c => c.opts.count && c.cols !== 'id')).toHaveLength(1);
    failCount = false;
    expect((await (await request('status=unread')).json()).total).toBe(1);
  });
  it('totals are keyed by every list filter so a cached count never answers a different filter', async () => {
    rows.push({ id:'c', user_id:'alice', tags:['private-a'], obsidian_path:'a/o.md', action_state:'pending', read_at:'2026-09-25' });
    expect((await (await request()).json()).total).toBe(2);
    expect((await (await request('status=read')).json()).total).toBe(1);
    expect((await (await request('status=unread')).json()).total).toBe(1);
    expect((await (await request('q=zzz')).json()).total).toBe(2); // fake db ignores ilike; only the key matters
    expect(calls.filter(c => c.opts.count && c.cols !== 'id')).toHaveLength(4);
  });
});
