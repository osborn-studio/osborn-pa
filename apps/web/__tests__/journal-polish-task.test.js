import { describe, it, expect, vi } from 'vitest';
const chatCompletion = vi.fn(async () => '润色后');
vi.mock('../app/api/lib/knowledge/llm.js', () => ({ chatCompletion }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: async () => ({ userId: 'u', source: 'session' }) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({}) }));
vi.mock('../app/api/lib/repositories/activity-supabase.js', () => ({ createActivityRepository: () => ({}) }));
vi.mock('../app/api/lib/repositories/journal-supabase.js', () => ({ createJournalRepository: () => ({}), createReviewSessionRepository: () => ({}) }));
vi.mock('../app/api/lib/services/timeline-journal.js', () => ({
  shanghaiDayBounds: () => ({}),
  generateJournalEntry: async (input, deps) => ({ body: await deps.refine('草稿') }),
}));
const { POST } = await import('../app/api/journal/route.js');

describe('journal polish', () => {
  it('uses the polish task with the request signal', async () => {
    const request = new Request('https://pa.example/api/journal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date: '2026-09-29' }) });
    const res = await POST(request);
    expect((await res.json()).entry.body).toBe('润色后');
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ task: 'polish', signal: request.signal });
    expect(chatCompletion.mock.calls[0][0].messages[0].content).toContain('润色');
  });
});
