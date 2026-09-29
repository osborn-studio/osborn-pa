import { createLlmAdminHandler } from '../lib/llm/admin.js';
import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { testModel } from '../lib/llm/client.js';
export const maxDuration = 30;
export const POST = createLlmAdminHandler({ env: () => process.env, authenticate: request => resolveAuthorizedUser(request, { integrationToken: null }), supabase: getServiceSupabase, testModel });
