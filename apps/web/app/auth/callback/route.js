// app/auth/callback/route.js — exchanges the email-link `code` for a
// session, then redirects (design doc 37, Phase 1).
//
// Used by BOTH email-confirmation (register) and password-recovery
// (reset) links. The `next` query param controls where to land:
//   - confirmation → / (default)
//   - recovery     → /auth/reset?stage=set  (to type the new password)

import { NextResponse } from 'next/server';
import { safeNextPath } from '../../../lib/auth/redirects';
import { getServerSupabase } from '../../../lib/supabase/server';

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = safeNextPath(searchParams.get('next'), '/');

  if (code) {
    const supabase = await getServerSupabase();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
    return NextResponse.redirect(`${origin}/login?error=auth_failed`);
  }

  // No code — bounce to login.
  return NextResponse.redirect(`${origin}/login`);
}
