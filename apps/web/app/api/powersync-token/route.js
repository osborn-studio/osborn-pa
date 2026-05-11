// app/api/powersync-token/route.js
// Phase E-4 — Mint a short-lived Supabase-compatible JWT for the
// @powersync/web client.
//
// PowerSync Dashboard is configured with "Use Supabase Auth", so the
// service trusts tokens signed with SUPABASE_JWT_SECRET (HS256). humaner.me
// itself does NOT use Supabase Auth on the client — it uses cookie
// (humaner_session) + INBOX_TOKEN bearer for API auth. This route bridges
// the two:
//
//   client (cookie session)
//      │  GET /api/powersync-token
//      ▼
//   this route  →  signs JWT with SUPABASE_JWT_SECRET, sub=osborn
//      │
//      ▼
//   PowerSync (verifies signature with the same shared secret)
//
// The single user is hard-coded as 'osborn'; multi-user lands later by
// reading the authenticated session and using its user id as `sub`.
//
// Auth:
//   - Cookie `humaner_session` valid → mint token.
//   - OR Bearer INBOX_TOKEN (for the bot capture surface) → mint token.
//   - Otherwise 401.

import { NextResponse } from 'next/server';
import { SignJWT } from 'jose';

const TOKEN_TTL_SECONDS = 60 * 60;        // 1h — PowerSync re-fetches on expiry.
const ISSUER_FALLBACK = 'humaner.me';
const DEFAULT_USER_ID = 'osborn';          // Single-user app.

function isAuthorised(request) {
  // Path A: existing session cookie set after /login.
  const cookieHeader = request.headers.get('cookie') || '';
  if (/(?:^|;\s*)humaner_session=/.test(cookieHeader)) return true;

  // Path B: bot/server-side caller with the inbox bearer.
  const auth = request.headers.get('authorization') || '';
  const inbox = process.env.INBOX_TOKEN;
  if (inbox && auth === `Bearer ${inbox}`) return true;

  return false;
}

function configurationError(detail) {
  return NextResponse.json(
    { error: 'powersync_not_configured', detail },
    { status: 503 },
  );
}

export async function GET(request) {
  if (!isAuthorised(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const endpoint = process.env.NEXT_PUBLIC_POWERSYNC_URL;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL || '';

  if (!endpoint) return configurationError('NEXT_PUBLIC_POWERSYNC_URL is not set');
  if (!jwtSecret) return configurationError('SUPABASE_JWT_SECRET is not set');

  // Supabase Auth convention: iss = "<project>/auth/v1", aud = "authenticated".
  const issuer = supabaseUrl
    ? `${supabaseUrl.replace(/\/$/, '')}/auth/v1`
    : ISSUER_FALLBACK;

  const secret = new TextEncoder().encode(jwtSecret);
  const token = await new SignJWT({
    role: 'authenticated',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(DEFAULT_USER_ID)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(secret);

  return NextResponse.json(
    { token, endpoint, expires_in: TOKEN_TTL_SECONDS, user_id: DEFAULT_USER_ID },
    {
      headers: {
        // Prevent CDN/proxy caching — tokens are per-request.
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  );
}
