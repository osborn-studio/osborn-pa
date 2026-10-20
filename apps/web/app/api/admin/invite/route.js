// Second-user §4.1 admin invitations. Logic and tests: app/api/lib/invite/admin-invite.js,
// __tests__/admin-invite.test.js. Admin gate: ownerAdmin (integration-auth.js), session only.
import { createAdminInviteHandlers, inviteAdminGate } from '../../lib/invite/admin-invite.js';
import { getServiceSupabase } from '../../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';
const handlers = createAdminInviteHandlers({ adminGate: request => inviteAdminGate(request), supabase: getServiceSupabase });
export const GET = request => handlers.GET(request);
export const POST = request => handlers.POST(request);
