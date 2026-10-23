// W2 (2026-10-23) invite set-password fallback; logic and tests: app/api/lib/auth/invite-session.js.
import { createSetPasswordHandler } from '../../lib/auth/invite-session.js';
import { createRouteHandlerSupabase } from '../../../../lib/supabase/server.js';

export const dynamic = 'force-dynamic';
export const POST = createSetPasswordHandler({ route: createRouteHandlerSupabase });
