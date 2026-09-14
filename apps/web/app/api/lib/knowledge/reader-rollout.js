const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonicalId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

// Calling without an identity checks whether the route shell exists. Every
// private handler MUST repeat this check with the server-authenticated user.
export function knowledgeReaderEnabled(userId) {
  const mode = process.env.KNOWLEDGE_READER_V2;
  if (!['on', 'owner', 'allowlist'].includes(mode)) return false;
  if (mode === 'on' && !['development', 'test'].includes(process.env.NODE_ENV)) return false;
  if (userId === undefined) return true;
  const id = canonicalId(userId);
  if (!id) return false;
  // 'on' is retained only for explicit all-authenticated development/test use.
  // Owner alpha uses 'owner'; invite beta uses an explicit UUID allowlist.
  if (mode === 'on') return true;
  if (mode === 'owner') return id === canonicalId(process.env.OWNER_USER_ID);
  return (process.env.KNOWLEDGE_READER_ALLOWLIST || '').split(',')
    .some(value => canonicalId(value.trim()) === id);
}
