// app/auth/callback/route.js — turns an email link into a session, then redirects (design doc 37, Phase 1;
// second-user design §4.1).
//
// Two link shapes:
//   - `code`                 PKCE exchange: email confirmation (register) and password recovery (reset).
//   - `token_hash` + `type`  email OTP verification. The invite email template links here with
//                            `type=invite`; an invited user always lands on /auth/set-password to choose a
//                            password (whatever `next` says). Other email OTP types honour a safe `next`.
// The `next` query param controls where to land:
//   - confirmation → / (default)
//   - recovery     → /auth/reset?stage=set  (to type the new password)
//   - invite       → /auth/set-password      (fixed)
// A failed invite link (expired, already used, malformed — verifyOtp type=invite, or a PKCE exchange
// headed for /auth/set-password) lands on /auth/invite-expired, which explains how to get a new link;
// the generic /login?error=auth_failed is useless to an invitee who has no password yet.

import { NextResponse } from 'next/server';
import { recordAudit } from '../../api/lib/audit.js';
import { safeNextPath } from '../../../lib/auth/redirects';
import { createRouteHandlerSupabase } from '../../../lib/supabase/server';

const EMAIL_OTP_TYPES = new Set(['invite', 'recovery', 'email', 'signup', 'magiclink', 'email_change']);
const INVITE_LANDING = '/auth/set-password';
const INVITE_LANDING_VERIFIED = `${INVITE_LANDING}?from=invite`; // `from` is telemetry only; the page ignores its value
const INVITE_FAILED = '/auth/invite-expired';

// W2 (2026-10-23): evidence for the next incident. user_id and the verification route only: never the token,
// the email or the URL. recordAudit swallows its own failures, the catch covers a rejected stub or a throw.
async function auditInviteLink(data, via) {
  const userId = data?.user?.id;
  if (!userId) return;
  try { await recordAudit({ userId, event: 'invite.link_verified', payload: { via } }); } catch { /* audit is best effort */ }
}

// Every redirect from this route carries (or may carry) session cookies: never cacheable.
const finish = (applyCookies, response) => {
  const res = applyCookies(response);
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
};

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type');
  const next = safeNextPath(searchParams.get('next'), '/');

  if (code) {
    const { supabase, applyCookies } = createRouteHandlerSupabase(request);
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      if (next === INVITE_LANDING) await auditInviteLink(data, 'code');
      return finish(applyCookies, NextResponse.redirect(`${origin}${next === INVITE_LANDING ? INVITE_LANDING_VERIFIED : next}`));
    }
    return finish(applyCookies, NextResponse.redirect(`${origin}${next === INVITE_LANDING ? INVITE_FAILED : '/login?error=auth_failed'}`));
  }

  if (tokenHash) {
    if (!EMAIL_OTP_TYPES.has(type)) return NextResponse.redirect(`${origin}/login?error=auth_failed`);
    const { supabase, applyCookies } = createRouteHandlerSupabase(request);
    const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (error) return finish(applyCookies, NextResponse.redirect(`${origin}${type === 'invite' ? INVITE_FAILED : '/login?error=auth_failed'}`));
    if (type === 'invite') await auditInviteLink(data, 'token_hash');
    return finish(applyCookies, NextResponse.redirect(`${origin}${type === 'invite' ? INVITE_LANDING_VERIFIED : next}`));
  }

  // No code — bounce to login.
  return NextResponse.redirect(`${origin}/login`);
}
