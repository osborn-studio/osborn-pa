// apps/web/lib/life-horizon-adapter.js
// Task 8 — Web adapter for @osborn-pa/life-horizon (plan §Task 8; design doc
// §7.2, §9). Maps PA inputs (goals, schedule summary, knowledge candidates,
// weather, sanitized health summary) into the domain context, invokes
// buildDailyDecision, and projects the output through toCloudSummary so only
// the privacy-safe shape crosses the wire. No rule logic lives here — every
// decision is produced by the shared domain package.

import { buildDailyDecision, toCloudSummary } from "@osborn-pa/life-horizon";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function coerceArray(value) {
  return Array.isArray(value) ? value : [];
}

function coerceObject(value) {
  return isPlainObject(value) ? value : {};
}

function coerceString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Build the domain daily context from a PA request body. The request never
 * carries raw health samples — only summary fields — but we still route the
 * inbound `healthSummary` through the domain's models entry point so any raw
 * key that slipped through the wire is stripped before rule evaluation.
 */
export function toDailyContext(input = {}) {
  const body = isPlainObject(input) ? input : {};
  return {
    date: coerceString(body.date),
    timezone: coerceString(body.timezone),
    now: body.now,
    goals: coerceArray(body.goals),
    // The domain models expect `schedule/knowledge/weather/health` at ingest
    // (normalizeDailyContext maps them to *Summary fields). Pass them through
    // untouched — the adapter never mutates domain shapes.
    schedule: coerceObject(body.schedule),
    scheduleSummary: coerceObject(body.schedule),
    knowledge: coerceArray(body.knowledge),
    knowledgeCandidates: coerceArray(body.knowledge),
    weather: coerceObject(body.weather),
    weatherSummary: coerceObject(body.weather),
    lifeReason: isPlainObject(body.lifeReason) ? body.lifeReason : null,
    healthSummary: coerceObject(body.healthSummary),
    feedbackHistory: coerceArray(body.feedbackHistory),
  };
}

/**
 * Produce a privacy-safe cloud summary from PA request inputs. The adapter
 * owns the mapping only — every rule, protocol, and copy string is imported
 * from @osborn-pa/life-horizon.
 */
export function buildCloudSafeDecision(input = {}) {
  const context = toDailyContext(input);
  const decision = buildDailyDecision(context);
  return toCloudSummary(decision);
}
