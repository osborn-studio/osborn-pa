// proxy.js — Supabase Auth gate (design doc 37, Phase 1).
//
// Next.js 16 renamed the request boundary from middleware to proxy. The
// session behavior remains unchanged: refresh Supabase auth on every request,
// redirect unauthenticated UI requests to /login, and let API routes enforce
// their own token/session policies.

import { updateSession } from './lib/supabase/middleware';

export async function proxy(request) {
  return updateSession(request);
}

// Allow Service Worker (/sw.js) + PWA assets + clipper to load before login
// so the offline shell can install for unauthenticated visitors.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|avatars|manifest.json|apple-touch-icon|clipper|sw\\.js|icons).*)',
  ],
};
