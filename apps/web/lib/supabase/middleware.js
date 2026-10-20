// lib/supabase/middleware.js — session refresh + auth gate for middleware.
//
// Multi-tenant auth foundation (design doc 37, Phase 1). Validates a real
// Supabase Auth user and refreshes the browser session cookies.
//
// Returns a NextResponse that either (a) carries refreshed auth cookies
// and continues, or (b) redirects to /login when there's no valid user.

import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';
import { safeNextPath } from '../auth/redirects';

// Path prefixes reachable WITHOUT a session.
const PUBLIC_PREFIXES = [
  '/login',
  '/register',
  '/auth', // /auth/callback, /auth/reset
  '/api', // API routes do their own (token / session) auth
];

function isPublicPath(pathname) {
  return PUBLIC_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

// Phase 0 hardening (blueprint v2 §14.6), refined by second-user §4.1: unless
// SIGNUPS_ENABLED=true, /register itself passes through so the page can show the
// "registration is by invitation" notice — app/register/page.js then never sends
// the sign-up form to the browser — and any /register/* sub-path still redirects
// to /login. Defense-in-depth on top of the Supabase-side disable_signup toggle.
function signupsEnabled() {
  return process.env.SIGNUPS_ENABLED === 'true';
}

function isRegisterPath(pathname) {
  return pathname === '/register' || pathname.startsWith('/register/');
}

function isAuthEntryPath(pathname) {
  return pathname === '/login' || pathname === '/register';
}

function redirectWithSessionCookies(url, response) {
  const redirect = NextResponse.redirect(url);
  for (const cookie of response.cookies.getAll()) {
    redirect.cookies.set(cookie);
  }
  return redirect;
}

function requestedPath(request) {
  return safeNextPath(
    `${request.nextUrl.pathname}${request.nextUrl.search || ''}`,
    '/',
  );
}

export async function updateSession(request) {
  let response = NextResponse.next({ request });

  if (isRegisterPath(request.nextUrl.pathname) && request.nextUrl.pathname !== '/register' && !signupsEnabled()) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

  // If auth env isn't configured yet, fail OPEN to the login page rather
  // than 500-ing every request. (Should only happen before the
  // NEXT_PUBLIC_ vars are set.)
  if (!url || !key) {
    if (isPublicPath(request.nextUrl.pathname)) return response;
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', requestedPath(request));
    return NextResponse.redirect(loginUrl);
  }

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // IMPORTANT: getUser() re-validates the JWT with Supabase. Do not use
  // getSession() for the gate — it only decodes the cookie.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (user && isAuthEntryPath(pathname)) {
    const next = safeNextPath(request.nextUrl.searchParams?.get('next'), '/');
    return redirectWithSessionCookies(new URL(next, request.url), response);
  }

  if (!user && !isPublicPath(pathname)) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', requestedPath(request));
    return redirectWithSessionCookies(loginUrl, response);
  }

  return response;
}

export { isPublicPath };
