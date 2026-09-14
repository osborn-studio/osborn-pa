import 'server-only';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonicalId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

/**
 * Presentation rollout only. Supply data.user.id from a successful server
 * Supabase auth.getUser(), never getSession(), client props, or owner fallback.
 * Missing/expired identity always denies, including development/test 'on'.
 * Recompute on each authenticated request, expiry/sign-out and account change;
 * never cache this boolean across users. Existing API authorization still runs.
 * Config injection replaces the entire environment for deterministic tests.
 * Only pass the boolean to a future client shell, never config or this module.
 */
export function paShellEnabled(userId, config = process.env) {
  const id = canonicalId(userId);
  if (!id || !config) return false;
  switch (config.PA_SHELL_V3) {
    case 'owner':
      return id === canonicalId(config.OWNER_USER_ID);
    case 'allowlist':
      return typeof config.PA_SHELL_V3_ALLOWLIST === 'string'
        && config.PA_SHELL_V3_ALLOWLIST.split(',').some(value => canonicalId(value.trim()) === id);
    case 'on':
      return config.NODE_ENV === 'development' || config.NODE_ENV === 'test';
    default:
      return false;
  }
}
