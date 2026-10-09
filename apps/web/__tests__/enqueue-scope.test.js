// __tests__/enqueue-scope.test.js
// Wiring PR — enqueue() must stamp user_id on articles_queue inserts
// when a scope carries userId, so migration 0016 can drop the owner
// default and RLS on articles_queue actually enforces isolation.
// P0-a3: the default is gone, so a call with no user at all fails closed.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';

function makeFakeSupabase() {
  const calls = { table: null, payload: null };
  const builder = {
    insert(payload) { calls.payload = payload; return builder; },
    select() { return builder; },
    single() { return Promise.resolve({ data: { id: 'q1' }, error: null }); },
  };
  const sb = { from(t) { calls.table = t; return builder; } };
  return { sb, calls };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => globalThis.__fakeSb,
}));

let enqueue, createKnowledgeRepository, _resetClient;
let fake;

beforeEach(async () => {
  vi.stubEnv('SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon');
  ({ enqueue, _resetClient } = await import('../app/api/lib/knowledge/supabase.js'));
  ({ createKnowledgeRepository } = await import(
    '../app/api/lib/repositories/knowledge-supabase.js'
  ));
  fake = makeFakeSupabase();
  globalThis.__fakeSb = fake.sb;
  _resetClient();
});

describe('enqueue()', () => {
  it('stamps user_id when scope.userId is present', async () => {
    await enqueue(
      { title: 't', content: 'c', folder: 'f', filename: 'x.md' },
      { userId: OWNER },
    );
    expect(fake.calls.table).toBe('articles_queue');
    expect(fake.calls.payload.user_id).toBe(OWNER);
  });

  it('fails closed without any user: articles_queue has had no owner default since 20260703191800', async () => {
    await expect(enqueue({ title: 't', content: 'c', folder: 'f', filename: 'x.md' }))
      .rejects.toMatchObject({ code: 'USER_REQUIRED' });
    expect(fake.calls.payload).toBeNull();
  });

  it('falls back to article.userId when scope has no userId, and refuses when neither has one', async () => {
    await enqueue(
      { title: 't', content: 'c', folder: 'f', filename: 'x.md', userId: OWNER },
      { userId: null, scopeReads: false },
    );
    expect(fake.calls.payload.user_id).toBe(OWNER);
    await expect(enqueue(
      { title: 't', content: 'c', folder: 'f', filename: 'x.md' },
      { userId: null, scopeReads: false },
    )).rejects.toMatchObject({ code: 'USER_REQUIRED' });
  });
});

describe('knowledge repository forwards scope to enqueue', () => {
  it('createKnowledgeRepository({userId}).enqueue → stamps user_id', async () => {
    const repo = createKnowledgeRepository({ userId: OWNER });
    await repo.enqueue({ title: 't', content: 'c', folder: 'f', filename: 'x.md' });
    expect(fake.calls.payload.user_id).toBe(OWNER);
  });
});
