'use client';
// lib/supabase/client.js — browser-side Supabase client for Auth.
//
// Multi-tenant auth foundation (design doc 37, Phase 1). Uses
// @supabase/ssr so the auth session is stored in cookies that the
// Next.js middleware + server components can also read. Every browser
// auth call (signUp, signInWithPassword, signOut, updateUser,
// resetPasswordForEmail) goes through this client.
//
// Reads NEXT_PUBLIC_-prefixed env so the values are available in the
// browser bundle. Mirror them from the server-side SUPABASE_URL /
// SUPABASE_ANON_KEY in .env.local + Vercel.

import { createBrowserClient } from '@supabase/ssr';

let _client = null;

export function getBrowserSupabase() {
  if (_client) return _client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required for auth',
    );
  }
  _client = createBrowserClient(url, key);
  return _client;
}

export default getBrowserSupabase;
