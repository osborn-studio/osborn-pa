import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { createGoalCommandHandler } from '../lib/knowledge/goal-command.js';

export const maxDuration = 15;
export const POST = createGoalCommandHandler({ resolveUser: resolveAuthorizedUser, getSupabase: getServiceSupabase });
