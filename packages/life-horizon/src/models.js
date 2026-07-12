const HEALTH_RAW_KEY_PATTERN = /(^raw[A-Z0-9])|Samples$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneArray(value) {
  return Array.isArray(value) ? value.slice() : [];
}

function normalizeGoals(goals) {
  return cloneArray(goals);
}

function normalizeScheduleSummary(schedule) {
  if (!isPlainObject(schedule)) return { blocks: [] };
  return {
    ...schedule,
    blocks: cloneArray(schedule.blocks),
  };
}

function normalizeKnowledgeCandidates(knowledge) {
  return cloneArray(knowledge);
}

function normalizeWeatherSummary(weather) {
  if (!isPlainObject(weather)) return {};
  return { ...weather };
}

function normalizeLifeReason(lifeReason) {
  if (!isPlainObject(lifeReason)) return null;
  return { ...lifeReason };
}

function normalizeFeedbackHistory(feedbackHistory) {
  return cloneArray(feedbackHistory);
}

export function stripRawHealthKeys(health) {
  if (!isPlainObject(health)) return {};
  const summary = {};
  for (const [key, value] of Object.entries(health)) {
    if (HEALTH_RAW_KEY_PATTERN.test(key)) continue;
    if (Array.isArray(value)) continue;
    summary[key] = value;
  }
  return summary;
}

export function normalizeDailyContext(input = {}) {
  return {
    date: typeof input.date === 'string' ? input.date : null,
    timezone: typeof input.timezone === 'string' ? input.timezone : null,
    goals: normalizeGoals(input.goals),
    scheduleSummary: normalizeScheduleSummary(input.schedule),
    knowledgeCandidates: normalizeKnowledgeCandidates(input.knowledge),
    weatherSummary: normalizeWeatherSummary(input.weather),
    lifeReason: normalizeLifeReason(input.lifeReason),
    healthSummary: stripRawHealthKeys(input.health),
    feedbackHistory: normalizeFeedbackHistory(input.feedbackHistory),
  };
}
