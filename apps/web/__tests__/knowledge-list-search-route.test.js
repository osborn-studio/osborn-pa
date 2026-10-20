// /api/knowledge-list?q= ranked search path (knowledge loop item 5).
import { describe, it, expect, vi, beforeEach } from 'vitest';
const search = vi.hoisted(() => ({ rpc: null, noService: false }));
const grants = vi.hoisted(() => ({ check: null }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: vi.fn(), getServiceSupabase: () => { if (search.noService) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing'); return { rpc: (...args) => search.rpc(...args), from: () => { throw new Error('no badges here'); } }; }, applyReadScope: (q,s) => s.scopeReads ? q.eq('user_id', s.userId) : q }));
vi.mock('../app/api/lib/brain-cloud/list-badges.js', () => ({ attachMachineBadges: async rows => rows }));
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
    userHasFeature: (...args) => grants.check(...args),
  };
});
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn(), buildScope: ({userId}) => ({ userId, scopeReads: true }) }));
vi.mock('../app/api/lib/knowledge/workspace-store.js', () => ({ workspaceSavedUrlIds: vi.fn() }));
vi.mock('../app/api/lib/knowledge/text-search.js', async importOriginal => ({ ...(await importOriginal()), semanticHits: vi.fn(async () => []) }));
import { getSupabase } from '../app/api/lib/knowledge/supabase.js';
import { semanticHits } from '../app/api/lib/knowledge/text-search.js';
import { spendRefusal } from '../app/api/lib/llm/admission.js';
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
  grants.check = vi.fn(async () => true); semanticHits.mockClear();
  rows = [{ id:'a', user_id:'alice', tags:['private-a'], obsidian_path:'a/n.md', action_state:'pending' },
    { id:'b', user_id:'bob', tags:['private-b'], obsidian_path:'b/n.md', action_state:'pending' }];
  resolveAuthorizedUser.mockResolvedValue({ userId:'alice' });
  workspaceSavedUrlIds.mockResolvedValue({ member:true, savedUrlIds:['a','b'] });
  getSupabase.mockReturnValue(db());
  ({ GET } = await import('../app/api/knowledge-list/route.js'));
});
describe('ranked search through the list', () => {
  beforeEach(() => {
    rows.push({ id:'c', user_id:'alice', tags:[], obsidian_path:'a/c.md', action_state:'pending', read_at:'2026-09-25' });
    search.rpc = vi.fn(async () => ({ data: [
      { saved_id:'c', rank:3, fields:['title'], snippet:null },
      { saved_id:'b', rank:2, fields:['analysis'], snippet:'not alice' },
      { saved_id:'a', rank:1, fields:['body'], snippet:'正文片段' },
    ], error: null }));
  });
  it('returns the owner rows in rank order with match details and a filtered total', async () => {
    const body = await (await request('q=%20大模型%20')).json();
    expect(search.rpc).toHaveBeenCalledWith('knowledge_search', { p_user:'alice', p_query:'大模型', p_limit:200, p_filters:{}, p_machine:false });
    expect(body.articles.map(a => [a.id, a.search])).toEqual([['c', { fields:['title'], snippet:null }], ['a', { fields:['body'], snippet:'正文片段' }]]);
    expect(body.total).toBe(2); expect(body.search).toEqual({ ranked:true, matched:3 });
    // Other filters still apply to the ranked ids.
    const unread = await (await request('q=x&status=unread')).json();
    expect(unread.articles.map(a => a.id)).toEqual(['a']);
    const paged = await (await request('q=x&limit=1&page=2')).json();
    expect(paged.articles.map(a => a.id)).toEqual(['a']); expect(paged.pages).toBe(2);
  });
  it('an exhausted embedding quota keeps the keyword hits and says why the semantic half is missing', async () => {
    semanticHits.mockRejectedValueOnce(spendRefusal('SPEND_LIMIT', { remaining: 0 }));
    const body = await (await request('q=大模型')).json();
    expect(body.articles.map(a => a.id)).toEqual(['c', 'a']);
    expect(body.search).toEqual({ ranked: true, matched: 3, semantic_quota: { code: 'SPEND_LIMIT', message: '今日额度已用完' } });
    expect(semanticHits).toHaveBeenCalledWith(expect.anything(), 'alice', '大模型', expect.objectContaining({ exclude: expect.any(Set) }));
    // Other semantic failures still degrade silently to keyword-only results.
    semanticHits.mockRejectedValueOnce(new Error('KNOWLEDGE_SEMANTIC_UNAVAILABLE'));
    expect((await (await request('q=大模型')).json()).search).toEqual({ ranked: true, matched: 3 });
  });
  it('no hits is an empty page, never an unfiltered list', async () => {
    search.rpc = vi.fn(async () => ({ data: [], error: null }));
    const body = await (await request('q=nothing')).json();
    expect(body.articles).toEqual([]); expect(body.total).toBe(0);
  });
  it('falls back to the title match when the RPC is not deployed, and fails on real errors', async () => {
    search.rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202' } }));
    const body = await (await request('q=x')).json();
    expect(body.search).toEqual({ ranked:false }); expect(body.articles.map(a => a.id).sort()).toEqual(['a', 'c']);
    search.rpc = vi.fn(async () => ({ data: null, error: { code: '57014' } }));
    expect((await request('q=x')).status).toBe(500);
  });
  it('without service credentials the title match still works', async () => {
    search.rpc = vi.fn(async () => { throw new Error('should not be called'); });
    search.noService = true;
    const body = await (await request('q=x')).json();
    search.noService = false;
    expect(body.search).toEqual({ ranked:false }); expect(search.rpc).not.toHaveBeenCalled();
  });
  it('a workspace view keeps the title match', async () => {
    await request('q=x&workspace=w1');
    expect(search.rpc).not.toHaveBeenCalled();
  });
});

describe('semantic half of the list search needs the semantic_search grant (second-user design §3.2)', () => {
  beforeEach(() => {
    rows.push({ id:'c', user_id:'alice', tags:[], obsidian_path:'a/c.md', action_state:'pending' });
    search.rpc = vi.fn(async () => ({ data: [{ saved_id:'c', rank:3, fields:['title'], snippet:null }], error: null }));
    semanticHits.mockResolvedValue([{ saved_id:'a', rank:0.5, fields:['semantic'], snippet:null }]);
  });
  it('a user holding semantic_search gets keyword + semantic hits', async () => {
    grants.check = vi.fn(async () => true);
    const body = await (await request('q=x')).json();
    expect(grants.check).toHaveBeenCalledWith('alice', 'semantic_search');
    expect(semanticHits).toHaveBeenCalledTimes(1);
    expect(body.articles.map(a => a.id)).toEqual(['c', 'a']);
  });
  it('a knowledge_reader-only user never reaches semantic retrieval (no embedding spend) and keeps the keyword hits', async () => {
    grants.check = vi.fn(async (_user, feature) => feature !== 'semantic_search');
    const body = await (await request('q=x')).json();
    expect(grants.check).toHaveBeenCalledWith('alice', 'semantic_search');
    expect(semanticHits).not.toHaveBeenCalled();
    expect(body.articles.map(a => a.id)).toEqual(['c']);
    expect(body.search).toEqual({ ranked: true, matched: 1 });
  });
  it('a grant lookup failure fails closed to keyword-only results', async () => {
    grants.check = vi.fn(async (_user, feature) => { if (feature === 'semantic_search') throw new Error('rpc down'); return true; });
    const res = await request('q=x');
    expect(res.status).toBe(200);
    expect(semanticHits).not.toHaveBeenCalled();
    expect((await res.json()).articles.map(a => a.id)).toEqual(['c']);
  });
  it('a list request without a query never looks the grant up', async () => {
    await request('');
    expect(grants.check).not.toHaveBeenCalledWith('alice', 'semantic_search');
  });
});
