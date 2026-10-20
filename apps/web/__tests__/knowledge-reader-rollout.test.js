import { afterEach, describe, expect, it, vi } from 'vitest';
import { knowledgeReaderEnabled } from '../app/api/lib/knowledge/reader-api.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';
import { createReaderCommandHandler } from '../app/api/lib/knowledge/reader-api.js';
import { createReadingQueueHandler } from '../app/api/lib/knowledge/reading-queue-api.js';
import { createReadPolicyHandler } from '../app/api/lib/knowledge/read-policy-api.js';
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { readKnowledge } from '../app/api/lib/knowledge/reader-read-api.js';
import { GET as activity } from '../app/api/knowledge/activity/route.js';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', invited='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); getServiceSupabase.mockReset(); __resetFeatureCache(); });
describe('reader server rollout', () => {
  it('permits owner-only and explicit invite list without public enablement', async () => {
    vi.stubEnv('OWNER_USER_ID', owner);
    vi.stubEnv('KNOWLEDGE_READER_V2', 'owner');
    expect(await knowledgeReaderEnabled()).toBe(true);
    expect(await knowledgeReaderEnabled(owner)).toBe(true);
    expect(await knowledgeReaderEnabled(invited)).toBe(false);
    vi.stubEnv('KNOWLEDGE_READER_V2', 'allowlist');
    vi.stubEnv('KNOWLEDGE_READER_ALLOWLIST', 'invalid,' + invited.toUpperCase());
    expect(await knowledgeReaderEnabled(invited)).toBe(true);
    expect(await knowledgeReaderEnabled(owner)).toBe(false); // no grant (lookup fails closed here)
  });
  it('an unset or empty flag defers to the knowledge_reader grant (design §3.1)', async () => {
    const rpc = vi.fn(async (name, args) => ({ data: name === 'has_feature' && args.p_feature === 'knowledge_reader' && [owner, invited].includes(args.p_user), error: null }));
    getServiceSupabase.mockReturnValue({ rpc });
    const stranger = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    for (const value of [undefined, '']) {
      __resetFeatureCache();
      if (value === undefined) delete process.env.KNOWLEDGE_READER_V2; else vi.stubEnv('KNOWLEDGE_READER_V2', value);
      expect(await knowledgeReaderEnabled()).toBe(true);
      expect(await knowledgeReaderEnabled(owner)).toBe(true);
      expect(await knowledgeReaderEnabled(invited)).toBe(true);
      expect(await knowledgeReaderEnabled(stranger)).toBe(false);
      expect(await knowledgeReaderEnabled(null)).toBe(false);
    }
  });
  it('limits explicit all-authenticated mode to development and test', async () => {
    vi.stubEnv('KNOWLEDGE_READER_V2','on');
    for (const env of ['production','', 'staging']) {
      vi.stubEnv('NODE_ENV',env);expect(await knowledgeReaderEnabled()).toBe(false);expect(await knowledgeReaderEnabled(owner)).toBe(false);
    }
    for (const env of ['development','test']) {
      vi.stubEnv('NODE_ENV',env);expect(await knowledgeReaderEnabled(owner)).toBe(true);expect(await knowledgeReaderEnabled(null)).toBe(false);
    }
  });
  it.each(['off', 'true', 'OWNER'])('fails closed for mode %j, including the shell check', async mode => {
    vi.stubEnv('KNOWLEDGE_READER_V2', mode);vi.stubEnv('OWNER_USER_ID', owner);
    expect(await knowledgeReaderEnabled()).toBe(false);
    expect(await knowledgeReaderEnabled(owner)).toBe(false);
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('does not accept empty owner config or partial identifier matches', async () => {
    vi.stubEnv('KNOWLEDGE_READER_V2', 'owner');vi.stubEnv('OWNER_USER_ID','');
    expect(await knowledgeReaderEnabled(owner)).toBe(false);
    vi.stubEnv('KNOWLEDGE_READER_V2','allowlist');vi.stubEnv('KNOWLEDGE_READER_ALLOWLIST',owner+'extra');
    expect(await knowledgeReaderEnabled(owner)).toBe(false);
  });
  it.each(['value','reading','queue','policy-get','policy-put','items','item','activity'])('denies uninvited %s before any database access', async kind => {
    vi.stubEnv('KNOWLEDGE_READER_V2','owner');vi.stubEnv('OWNER_USER_ID',owner);
    const resolveUser=vi.fn(async()=>({userId:invited,source:'session'}));
    const getDatabase=vi.fn();
    resolveAuthorizedUser.mockImplementation(resolveUser);
    const options={resolveUser,getDatabase};
    const request=new Request('https://pa.example/api/knowledge/test',{headers:{origin:'https://pa.example'}});
    const handler=kind==='queue'?createReadingQueueHandler(options):kind.startsWith('policy-')?createReadPolicyHandler(kind==='policy-get'?'GET':'PUT',options):createReaderCommandHandler(kind,options);
    const response=kind==='items'?await readKnowledge(request):kind==='item'?await readKnowledge(request,owner):kind==='activity'?await activity(request):await handler(request,owner);
    expect(response.status).toBe(404);
    expect(getDatabase).not.toHaveBeenCalled();expect(getServiceSupabase).not.toHaveBeenCalled();
  });
});
