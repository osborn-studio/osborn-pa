// W1: a session user with an admin-issued temporary password sets their own password and clears
// app_metadata.password_change_required in one server write. Logic and tests: app/api/lib/account/forced-password.js,
// __tests__/account-password.test.js.
import { createForcedPasswordHandler } from '../../lib/account/forced-password.js';
import { resolveAuthorizedUser } from '../../lib/auth/resolve-user.js';
import { getServerSupabase } from '../../../../lib/supabase/server.js';
import { getServiceSupabase } from '../../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';
export const POST = createForcedPasswordHandler({ authenticate: request => resolveAuthorizedUser(request, { integrationToken: null }), sessionUser: async () => (await getServerSupabase()).auth.getUser(), supabase: getServiceSupabase });
