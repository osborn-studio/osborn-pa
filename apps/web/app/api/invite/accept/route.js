// Second-user §4.1 step 4: the invitee set a password → mark the invite accepted. Logic and tests:
// app/api/lib/invite/accept.js, __tests__/invite-accept.test.js.
import { createInviteAcceptHandler } from '../../lib/invite/accept.js';
import { resolveAuthorizedUser } from '../../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';
export const POST = createInviteAcceptHandler({ authenticate: request => resolveAuthorizedUser(request, { integrationToken: null }), supabase: getServiceSupabase });
