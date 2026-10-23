// POST /api/account/password (W1 design §3.5). For the session user whose account carries
// app_metadata.password_change_required (an admin-issued temporary password): the server changes the password
// and clears the flag in ONE Auth Admin write, so there is no separate "I changed it" report to forge and no
// window between the two. Accounts without the flag keep using the browser's updateUser (unchanged).
// Session only, same origin. The new password only passes through memory: never logged, echoed or audited.
// Security rests on the temporary password being unguessable; the read-back after the write only detects
// (and best-effort undoes) the case where an admin re-issued in the milliseconds between check and write.
import { assertSameOrigin, fail, failure, readJson, reply } from '../invite/http.js';
import { matchesPasswordCheck } from '../invite/temp-password.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 72;

async function metaOf(read) {
  let result;
  try { result = await read(); } catch { throw fail('PASSWORD_CHANGE_UNAVAILABLE', 503); }
  if (result?.error || !result?.data?.user) throw fail('PASSWORD_CHANGE_UNAVAILABLE', 503);
  return result.data.user.app_metadata || {};
}

// Best effort: leave the account flagged. Never throws.
async function reflag(sb, userId) {
  try { await sb.auth.admin.updateUserById(userId, { app_metadata: { password_change_required: true } }); } catch { /* the caller already fails */ }
}

// sessionUser: the cookie session's GoTrue-validated user (getUser(), current app_metadata); supabase: the service client
// (admin write + read-back).
export function createForcedPasswordHandler({ authenticate, sessionUser, supabase }) {
  return async request => {
    try {
      assertSameOrigin(request);
      const identity = await authenticate(request).catch(() => null);
      if (identity?.error || identity?.source !== 'session' || !UUID.test(identity?.userId || '')) throw fail('SESSION_REQUIRED', 401);
      const input = await readJson(request);
      const password = input && typeof input === 'object' && !Array.isArray(input) ? input.password : undefined;
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw fail('INVALID_INPUT', 422);
      const userId = identity.userId;
      const meta = await metaOf(sessionUser);
      if (meta.password_change_required !== true) throw fail('PASSWORD_CHANGE_NOT_REQUIRED', 409);
      if (matchesPasswordCheck(meta.temp_password_check, password)) throw fail('PASSWORD_UNCHANGED', 422);
      const sb = await supabase();
      let write;
      try {
        write = await sb.auth.admin.updateUserById(userId, { password, app_metadata: { password_change_required: false } });
      } catch { throw fail('PASSWORD_CHANGE_FAILED', 502); }
      if (write?.error) throw fail('PASSWORD_REJECTED', 422);
      let after;
      try { after = await metaOf(() => sb.auth.admin.getUserById(userId)); } catch { after = null; }
      if (!after) { await reflag(sb, userId); throw fail('PASSWORD_CHANGE_FAILED', 502); }
      if (matchesPasswordCheck(after.temp_password_check, password)) { await reflag(sb, userId); throw fail('PASSWORD_UNCHANGED', 422); }
      return reply({ ok: true });
    } catch (e) { return failure(e); }
  };
}
