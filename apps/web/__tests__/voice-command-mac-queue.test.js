// mac_command_queue is RLS-locked (migration 20260925230000): only the service
// role may write it. The server route must therefore use the service client,
// never a fresh anon-key client.
import { describe, it, expect, vi, beforeEach } from 'vitest';
const inserts = [];
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({
  getServiceSupabase: () => ({ from: table => ({ insert: async row => { inserts.push({ table, row }); return { error: null }; } }) }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => { throw new Error('anon client must not be used for the command queue'); },
}));
import { POST } from '../app/api/voice-command/route.js';

beforeEach(() => {
  inserts.length = 0;
  vi.stubEnv('INTEGRATION_TOKEN', 'integ-tok');
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-must-not-be-used');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    model: 'gpt-4o-mini', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'mac_command', params: { text: '深度分析这篇文章' }, response: '已转交后台。' }) } }],
  })));
});

describe('voice-command mac_command queue write', () => {
  it('enqueues through the service client and reports success', async () => {
    const res = await POST(new Request('http://localhost:3000/api/voice-command', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer integ-tok' },
      body: JSON.stringify({ transcript: '动用秘密武器，深度分析这篇文章' }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toEqual({ success: true, queued: true });
    expect(inserts).toEqual([{ table: 'mac_command_queue', row: { command: '深度分析这篇文章', status: 'pending' } }]);
  });
});
