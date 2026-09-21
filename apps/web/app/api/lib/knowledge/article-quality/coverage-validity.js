import { isDeepStrictEqual } from 'node:util';
import { scoreAvailableArticleRevision } from './coverage.js';

// A coverage score is displayable only for these exact immutable bytes and rules.
// Re-evaluation is deterministic and offline; never upgrade it to v2 reading eligibility.
export function isCurrentCoverageScore(snapshot, revision) {
  if (!snapshot || typeof snapshot !== 'object' || !revision) return false;
  try {
    const expected = scoreAvailableArticleRevision(revision);
    return Object.entries(expected).every(([key, value]) => isDeepStrictEqual(snapshot[key], value));
  } catch { return false; }
}
