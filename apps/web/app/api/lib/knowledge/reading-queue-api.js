import { cursorTime } from './reader-queries.js';
import { resolveAuthorizedUser } from '../auth/resolve-user.js';
import { getServiceSupabase } from './supabase.js';
import { knowledgeReaderEnabled, isUUID, readerResponse, readerError } from './reader-api.js';
import { SCORING_IDENTITY, hashBody } from './article-quality/index.js';
import { evaluateReadingMetadataCandidate } from './reading-policy.js';
import { loadReadPolicy } from './read-policy-api.js';

const CURSOR_VERSION = 1;
const CURSOR_IDENTITY = hashBody(JSON.stringify(SCORING_IDENTITY));
const CURSOR_TTL = 86400000;
const SCAN_LIMIT = 50;
function readCursor(cursor, userId, policyVersion) {
  try {
    if (!cursor || cursor.length > 1500 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const anchor = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!anchor || anchor.user !== userId || anchor.identity_hash !== CURSOR_IDENTITY || anchor.scope !== 'collection' || anchor.policy_version !== policyVersion
      || anchor.version !== CURSOR_VERSION || !Number.isSafeInteger(anchor.expires) || anchor.expires <= Date.now()
      || !isUUID(anchor.id) || typeof anchor.time !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(anchor.time)
      || !Number.isFinite(Date.parse(anchor.time)) || new Date(anchor.time).toISOString().slice(0, 19) !== anchor.time.slice(0, 19)) throw new Error();
    return anchor;
  } catch { throw new Error('CURSOR_EXPIRED'); }
}
function nextCursor(last, userId, policyVersion) {
  return Buffer.from(JSON.stringify({ user: userId, scope: 'collection', identity_hash: CURSOR_IDENTITY, policy_version: policyVersion,
    time: cursorTime(last.item.first_seen_at), id: last.item.id, expires: Date.now() + CURSOR_TTL, version: CURSOR_VERSION })).toString('base64url');
}
function publicItem(entry, decision) {
  // Explicit projection: never spread candidate rows or full score snapshots.
  return {
    item: Object.fromEntries(['id', 'canonical_id', 'title_norm', 'url_norm', 'channel', 'first_seen_at'].map(key => [key, entry.item[key]])),
    revision_id: entry.revision.id,
    rule_score: { score: entry.score.score, max_score: entry.score.max_score, level: entry.score.level },
    after_read_value: entry.values?.find(value => value.phase === 'after_read')?.value ?? null,
    inclusion_reason: decision.reason_code, score_version: decision.score_version,
  };
}

export function createReadingQueueHandler({
  enabled = knowledgeReaderEnabled, resolveUser = resolveAuthorizedUser, getDatabase = getServiceSupabase,
} = {}) {
  return async request => {
    if (!(await enabled())) return readerError('NOT_FOUND', 404);
    try {
      const { userId } = await resolveUser(request);
      if (!userId) return readerError('UNAUTHORIZED', 401);
      if (!(await enabled(userId))) return readerError('NOT_FOUND', 404);
      const params = new URL(request.url).searchParams;
      if ([...params.keys()].some(key => !['scope', 'limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) return readerError('INVALID_QUERY', 400);
      if (params.has('scope') && params.get('scope') !== 'collection') return readerError('INVALID_SCOPE', 400);
      const limit = params.has('limit') ? Number(params.get('limit')) : 30;
      if ((params.has('limit') && !/^[1-9]\d?$/.test(params.get('limit'))) || !Number.isInteger(limit) || limit < 1 || limit > 50) return readerError('INVALID_LIMIT', 400);
      const database = getDatabase();
      const policy = await loadReadPolicy(database, userId);
      const anchor = params.has('cursor') ? readCursor(params.get('cursor'), userId, policy.version) : null;
      const { data: rows, error } = await database.rpc('knowledge_read_candidates', {
        p_user: userId, p_identity: SCORING_IDENTITY, p_limit: SCAN_LIMIT + 1,
        p_after_time: anchor?.time ?? null, p_after_id: anchor?.id ?? null,
      });
      if (error || !Array.isArray(rows)) throw new Error('KNOWLEDGE_CANDIDATES_QUERY_FAILED');
      const result = { policy, automatic: [], priority: [], scanned_count: 0, has_more: false, next_cursor: null };
      for (const row of rows.slice(0, SCAN_LIMIT)) {
        result.scanned_count++;
        // Access comes from the user-scoped RPC. Explicit priority has no
        // persistence in this slice and cannot be supplied by a request or row.
        const entry = { item: row.item, revision: row.revision, score: row.score, reader: row.reader, values: row.values, accessible: true };
        const decision = evaluateReadingMetadataCandidate(entry, policy);
        if (decision.bucket !== 'excluded') result[decision.bucket].push(publicItem(entry, decision));
        if (result.automatic.length + result.priority.length >= limit) break;
      }
      result.has_more = rows.length > result.scanned_count;
      if (result.has_more) result.next_cursor = nextCursor(rows[result.scanned_count - 1], userId, policy.version);
      return readerResponse(result);
    } catch (error) {
      if (error.message === 'CURSOR_EXPIRED') return readerError('CURSOR_EXPIRED', 400);
      return readerError('TEMPORARILY_UNAVAILABLE', 503);
    }
  };
}
