// middleware.js — Supabase Auth gate (design doc 37, Phase 1).
//
// Was: single shared-password cookie check.
// Now: real Supabase Auth — unauthenticated visitors are redirected to
// /login. The session is refreshed on every request so access tokens
// don't expire mid-session.
//
// Public paths (no session required): /login, /register, /auth/*, /api/*.
// API routes keep doing their own Bearer-token auth; per-user scoping of
// those routes lands in Phase 3.

import { updateSession } from './lib/supabase/middleware';

export async function middleware(request) {
  return updateSession(request);
}

// Allow Service Worker (/sw.js) + PWA assets + clipper to load before
// login so the offline shell can install for unauthenticated visitors.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|avatars|manifest.json|apple-touch-icon|clipper|sw\\.js|icons).*)',
  ],
};
