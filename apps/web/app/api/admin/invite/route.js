// Second-user §4.1 admin invitations. Logic and tests: app/api/lib/invite/admin-invite.js,
// __tests__/admin-invite.test.js.
import { createAdminInviteHandlers } from '../../lib/invite/admin-invite.js';
import { requireAdmin } from '../../lib/auth/admin-only.js';
import { getServiceSupabase } from '../../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';
const handlers = createAdminInviteHandlers({ requireAdmin: request => requireAdmin(request), supabase: getServiceSupabase });
export const GET = request => handlers.GET(request);
export const POST = request => handlers.POST(request);
