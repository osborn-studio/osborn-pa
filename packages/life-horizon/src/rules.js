export const SHORT_SLEEP_MINUTES = 390;
export const LOW_HRV_MS = 35;
export const RAIN_PROBABILITY_THRESHOLD = 0.6;

function hasFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function assessSleep(healthSummary) {
  const sleepMinutes = healthSummary && healthSummary.sleepMinutes;
  if (!hasFiniteNumber(sleepMinutes)) {
    return { known: false, short: false, sleepMinutes: null };
  }
  return {
    known: true,
    short: sleepMinutes < SHORT_SLEEP_MINUTES,
    sleepMinutes,
  };
}

export function assessHrv(healthSummary) {
  const hrvMs = healthSummary && healthSummary.hrvMs;
  if (!hasFiniteNumber(hrvMs)) {
    return { known: false, low: false, hrvMs: null };
  }
  return {
    known: true,
    low: hrvMs < LOW_HRV_MS,
    hrvMs,
  };
}

export function assessRain(weatherSummary) {
  if (!weatherSummary || typeof weatherSummary !== 'object') {
    return { known: false, raining: false };
  }
  const probability = weatherSummary.precipitationProbability;
  const condition = typeof weatherSummary.condition === 'string' ? weatherSummary.condition : '';
  const summary = typeof weatherSummary.summary === 'string' ? weatherSummary.summary : '';
  const raining =
    (hasFiniteNumber(probability) && probability >= RAIN_PROBABILITY_THRESHOLD) ||
    /rain|storm|shower/i.test(condition) ||
    /rain|storm|shower/i.test(summary);
  return {
    known: hasFiniteNumber(probability) || Boolean(condition) || Boolean(summary),
    raining,
    probability: hasFiniteNumber(probability) ? probability : null,
  };
}

export function assessRecovery(healthSummary) {
  const sleep = assessSleep(healthSummary);
  const hrv = assessHrv(healthSummary);
  const readiness = healthSummary && healthSummary.readinessScore;

  if (!sleep.known && !hrv.known && !hasFiniteNumber(readiness)) {
    return { state: 'unknown', signals: { sleep, hrv } };
  }

  const strained = (sleep.known && sleep.short) || (hrv.known && hrv.low);
  if (strained) {
    return { state: 'strained', signals: { sleep, hrv } };
  }
  const strong =
    (sleep.known && sleep.sleepMinutes >= 450) &&
    (hrv.known ? hrv.hrvMs >= 55 : true);
  if (strong) {
    return { state: 'strong', signals: { sleep, hrv } };
  }
  return { state: 'steady', signals: { sleep, hrv } };
}

export function completenessLevel(context) {
  const healthKnown = context.healthSummary && Object.keys(context.healthSummary).length > 0;
  const scheduleKnown =
    context.scheduleSummary &&
    Array.isArray(context.scheduleSummary.blocks) &&
    context.scheduleSummary.blocks.length > 0;
  const knowledgeKnown =
    Array.isArray(context.knowledgeCandidates) && context.knowledgeCandidates.length > 0;
  const signals = [healthKnown, scheduleKnown, knowledgeKnown].filter(Boolean).length;
  if (signals >= 3) return 'complete';
  if (signals === 2) return 'partial';
  return 'limited';
}
