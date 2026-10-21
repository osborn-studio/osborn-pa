// app/auth/invite-expired/page.js — where /auth/callback sends a failed invite link (expired, already used,
// malformed). No auth required (the middleware treats /auth/* as public). An invitee has no password yet, so
// the generic login error cannot help her: this page says the link is invalid or expired and that the
// administrator can resend it from Settings → Users. If the request still carries a valid session (she opened
// the link a second time after it had already signed her in) it offers to continue to /auth/set-password.
import { getServerSupabase } from '../../../lib/supabase/server';
import InviteExpired from './InviteExpired.jsx';

export const dynamic = 'force-dynamic';

async function hasSession() {
  try {
    const { data, error } = await (await getServerSupabase()).auth.getUser();
    return !error && Boolean(data?.user?.id);
  } catch {
    return false;
  }
}

export default async function InviteExpiredPage() {
  return <InviteExpired signedIn={await hasSession()} />;
}
