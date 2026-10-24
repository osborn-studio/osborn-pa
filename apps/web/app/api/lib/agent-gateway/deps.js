// app/api/lib/agent-gateway/deps.js
// The gateway's collaborators in one injectable record. Production gets the real service-layer functions; tests override
// individual entries (or the whole database) without mocking modules. Every collaborator here is an existing service
// function or a pure function: the gateway adds no queries of its own (G4).
import { after } from 'next/server.js';
import { resolveGoalRollovers, resolveMorningPriorities } from '@osborn-pa/domain';
import { featureEnabled } from '../auth/feature-grant.js';
import { getApiTokenLabel } from '../auth/api-token.js';
import { getServiceSupabase } from '../knowledge/supabase.js';
import { searchGrains } from '../knowledge/search.js';
import { buildLegacyCaptureInput } from '../knowledge/legacy-capture-adapter.js';
import { listGoalsReadOnly } from '../services/canonical-goals.js';
import { listScheduleItems } from '../services/canonical-schedule.js';
import { listGoalIdsForEvents } from '../services/canonical-life-links.js';

/**
 * May this user use `feature`? The same answer as route-auth.js userHasFeature (60 s cached has_feature, closed on every
 * error), without importing the session stack that module drags in: the gateway never touches sessions (G1) and stays
 * loadable from plain Node (the DB harness).
 */
async function userHasFeature(userId, feature, { getDb } = {}) {
  try {
    return (await featureEnabled(await getDb(), userId, feature)) === true;
  } catch {
    return false;
  }
}

/** The scope object the canonical services take; identical to resolve-user.js buildScope({ userId }) (a test pins that). */
const buildScope = ({ userId } = {}) => ({ userId: userId || null, scopeReads: !!userId });

function defaultSchedule(fn) {
  try { after(fn); } catch { void fn(); }
}

const DEFAULTS = Object.freeze({
  getDb: () => getServiceSupabase(),
  userHasFeature,
  now: () => new Date(),
  nowMs: () => Date.now(),
  schedule: defaultSchedule,
  buildScope,
  services: Object.freeze({
    searchGrains,
    listGoalsReadOnly,
    listScheduleItems,
    listGoalIdsForEvents,
    getApiTokenLabel,
    buildLegacyCaptureInput,
  }),
  domain: Object.freeze({ resolveGoalRollovers, resolveMorningPriorities }),
});

/** Defaults overlaid with `overrides` (one level deep for `services` / `domain`). */
export function resolveDeps(overrides = {}) {
  if (!overrides || Object.keys(overrides).length === 0) return DEFAULTS;
  return {
    ...DEFAULTS,
    ...overrides,
    services: { ...DEFAULTS.services, ...(overrides.services || {}) },
    domain: { ...DEFAULTS.domain, ...(overrides.domain || {}) },
  };
}
