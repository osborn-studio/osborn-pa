// Stand-in for apps/web/lib/supabase/server.js inside the HTTP layer: the "browser session" is the
// principal of the current harness request. The client is the real supabase-js against the local
// PostgREST, authenticated as that user (RLS applies), and auth.getUser() answers like GoTrue would.
import { createClient } from '@supabase/supabase-js';
import { currentStore } from '../lib/context.mjs';

export async function getServerSupabase() {
  const principal = currentStore()?.principal || null;
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: principal ? { headers: { Authorization: `Bearer ${principal.token}` } } : {},
  });
  client.auth.getUser = async () => principal
    ? { data: { user: { id: principal.id, email: principal.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } }, error: null }
    : { data: { user: null }, error: { message: 'Auth session missing!', status: 400 } };
  client.auth.getSession = async () => ({ data: { session: principal ? { access_token: principal.token, user: { id: principal.id, email: principal.email } } : null }, error: null });
  return client;
}
export default getServerSupabase;
