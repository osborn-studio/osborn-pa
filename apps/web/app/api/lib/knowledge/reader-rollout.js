import { featureEnabled, flagMode, flagUnset } from '../auth/feature-flag.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonicalId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

// KNOWLEDGE_READER_V2 is decided by the shared featureEnabled (auth/feature-flag.js), the same check
// knowledge-read / knowledge-content use: 'owner' → OWNER_USER_ID only; 'allowlist' →
// KNOWLEDGE_READER_ALLOWLIST or the `knowledge_reader` grant; unset/empty → the grant alone;
// 'on' → everyone, development/test only; anything else → nobody.
// Async: callers MUST await it (a Promise is truthy).
// Calling without an identity checks whether the route shell exists (the flag is not switched
// off). Every private handler MUST repeat this check with the server-authenticated user.
export async function knowledgeReaderEnabled(userId) {
  // KNOWLEDGE_READER_V2 has grant_fallback: unset/empty keeps the shell and lets the grant decide.
  if (!flagUnset('KNOWLEDGE_READER_V2') && !flagMode('KNOWLEDGE_READER_V2')) return false;
  if (userId === undefined) return true;
  if (!canonicalId(userId)) return false;
  return featureEnabled('KNOWLEDGE_READER_V2', userId);
}
