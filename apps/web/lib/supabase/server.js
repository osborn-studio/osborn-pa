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

import { createServerClient, parseCookieHeader } from '@supabase/ssr';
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

// Route handlers that RETURN a redirect (auth callback): collect the cookies the Supabase client wants to
// write and put them on the response the handler actually returns (the @supabase/ssr documented pattern),
// instead of relying on Next merging cookies().set() into a separately created NextResponse. `setAll`'s second
// argument carries the cache headers that keep a CDN from caching a response that sets session cookies.
export function createRouteHandlerSupabase(request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY are required for auth');
  }
  const pending = [];
  const extraHeaders = {};
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return parseCookieHeader(request.headers.get('cookie') ?? '').map(({ name, value }) => ({ name, value: value ?? '' }));
      },
      setAll(cookiesToSet, headers) {
        pending.push(...cookiesToSet);
        Object.assign(extraHeaders, headers || {});
      },
    },
  });
  return {
    supabase,
    applyCookies(response) {
      for (const { name, value, options } of pending) response.cookies.set(name, value, options);
      for (const [k, v] of Object.entries(extraHeaders)) response.headers.set(k, v);
      if (pending.length) response.headers.set('Cache-Control', 'private, no-store');
      return response;
    },
  };
}

export default getServerSupabase;
