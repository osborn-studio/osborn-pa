// lib/supabase/server.js — server-side Supabase client for Auth.
//
// Multi-tenant auth foundation (design doc 37, Phase 1). Used by route
// handlers + server components that need the authenticated user. Reads
// + writes the auth cookies via Next's cookies() store so the session
// stays in sync with the browser client.
//
// NOTE: always derive the user from getUser() (which re-validates the
// JWT against Supabase), never from getSession() (which trusts the
// cookie payload as-is) when making an authorization decision.

import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function getServerSupabase() {
  const cookieStore = await cookies();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY are required for auth');
  }
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // setAll can throw in a Server Component render (cookies are
          // read-only there). The middleware refreshes the session, so
          // this is safe to ignore.
        }
      },
    },
  });
}

export default getServerSupabase;
