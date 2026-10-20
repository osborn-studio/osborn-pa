import { flagAllowlist, flagMode } from '../auth/feature-flag.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonicalId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

// KNOWLEDGE_READER_V2 modes come from the shared FEATURE_FLAGS definition (auth/feature-flag.js),
// so this synchronous env-only check and the async featureEnabled('KNOWLEDGE_READER_V2', …) used by
// knowledge-read / knowledge-content cannot drift. The only difference: featureEnabled also admits
// holders of the `knowledge_reader` grant in allowlist mode; this check admits the env list only.
// Calling without an identity checks whether the route shell exists. Every
// private handler MUST repeat this check with the server-authenticated user.
export function knowledgeReaderEnabled(userId) {
  const mode = flagMode('KNOWLEDGE_READER_V2');
  if (!mode) return false;
  if (userId === undefined) return true;
  const id = canonicalId(userId);
  if (!id) return false;
  // 'on' is retained only for explicit all-authenticated development/test use.
  // Owner alpha uses 'owner'; invite beta uses an explicit UUID allowlist.
  if (mode === 'on') return true;
  if (mode === 'owner') return id === canonicalId(process.env.OWNER_USER_ID);
  return flagAllowlist('KNOWLEDGE_READER_V2').includes(id);
}
