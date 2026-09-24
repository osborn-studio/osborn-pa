const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const capturePrincipal = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

// Independent of reader rollout. These flags prepare an entry point; production
// activation is prohibited until writer coordination/coverage and migration.
// An identity-free check only checks the shell; repeat with authenticated ID.
export function knowledgeCaptureEnabled(userId, env = process.env) {
  const mode = env.KNOWLEDGE_CAPTURE_V2;
  if (!['on', 'owner', 'allowlist'].includes(mode)) return false;
  if (mode === 'on' && (env.VERCEL_ENV === 'production' || !['development', 'test'].includes(env.NODE_ENV))) return false;
  if (userId === undefined) return true;
  const id = capturePrincipal(userId);
  if (!id) return false;
  if (mode === 'on') return true;
  if (mode === 'owner') return id === capturePrincipal(env.OWNER_USER_ID?.trim());
  return (env.KNOWLEDGE_CAPTURE_ALLOWLIST || '').split(',').some(value => capturePrincipal(value.trim()) === id);
}

export function privateCaptureCredential(env = process.env) {
  const token = env.INTEGRATION_TOKEN?.trim();
  const publicTokens = [env.INBOX_TOKEN, env.NEXT_PUBLIC_INBOX_TOKEN].map(value => value?.trim()).filter(Boolean);
  // Explicit null is essential: undefined would restore the resolver's env default.
  return token && !publicTokens.includes(token) ? token : null;
}
