const CLOUD_TOP_LEVEL_KEYS = [
  'schemaVersion',
  'generatedAt',
  'date',
  'timezone',
  'topFocus',
  'decisions',
  'completeness',
  'scheduleSummary',
  'knowledgeBrief',
  'feedbackPrompt',
  'healthSummary',
  'weatherSummary',
];

const CLOUD_HEALTH_SUMMARY_KEYS = [
  'sleepMinutes',
  'hrvTrend',
  'activitySummary',
  'restingHeartRateTrend',
  'stressTrend',
  'dataCompleteness',
];

const CLOUD_WEATHER_SUMMARY_KEYS = [
  'city',
  'conditions',
  'temperatureBand',
  'precipitationRisk',
];

const CLOUD_DECISION_KEYS = [
  'category',
  'title',
  'action',
  'why',
  'evidence',
  'confidence',
  'suggestedTarget',
];

const CLOUD_TOP_FOCUS_KEYS = ['title', 'why', 'confidence'];

const CLOUD_SCHEDULE_BLOCK_KEYS = ['label', 'start', 'end', 'kind'];

const CLOUD_KNOWLEDGE_BRIEF_KEYS = ['title', 'excerpt', 'sourceId', 'sourceKind'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickAllowList(source, allowedKeys) {
  if (!isPlainObject(source)) return null;
  const projected = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      projected[key] = source[key];
    }
  }
  return projected;
}

function projectDecision(decision) {
  const projected = pickAllowList(decision, CLOUD_DECISION_KEYS);
  if (!projected) return null;
  if (Array.isArray(projected.evidence)) {
    projected.evidence = projected.evidence.slice();
  }
  if (isPlainObject(projected.suggestedTarget)) {
    projected.suggestedTarget = { ...projected.suggestedTarget };
  }
  return projected;
}

function projectDecisions(decisions) {
  if (!Array.isArray(decisions)) return [];
  const out = [];
  for (const decision of decisions) {
    const projected = projectDecision(decision);
    if (projected) out.push(projected);
  }
  return out;
}

function projectTopFocus(topFocus) {
  return pickAllowList(topFocus, CLOUD_TOP_FOCUS_KEYS);
}

function projectScheduleSummary(scheduleSummary) {
  if (!isPlainObject(scheduleSummary)) return null;
  const blocks = Array.isArray(scheduleSummary.blocks)
    ? scheduleSummary.blocks
        .map((block) => pickAllowList(block, CLOUD_SCHEDULE_BLOCK_KEYS))
        .filter(Boolean)
    : [];
  return { blocks };
}

function projectKnowledgeBrief(knowledgeBrief) {
  return pickAllowList(knowledgeBrief, CLOUD_KNOWLEDGE_BRIEF_KEYS);
}

function projectHealthSummary(healthSummary) {
  const projected = pickAllowList(healthSummary, CLOUD_HEALTH_SUMMARY_KEYS);
  if (!projected) return null;
  if (isPlainObject(projected.activitySummary)) {
    projected.activitySummary = { ...projected.activitySummary };
  }
  return projected;
}

function projectWeatherSummary(weatherSummary) {
  return pickAllowList(weatherSummary, CLOUD_WEATHER_SUMMARY_KEYS);
}

export function toCloudSummary(decision = {}) {
  const out = {};
  for (const key of CLOUD_TOP_LEVEL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(decision, key)) continue;
    switch (key) {
      case 'decisions':
        out.decisions = projectDecisions(decision.decisions);
        break;
      case 'topFocus': {
        const projected = projectTopFocus(decision.topFocus);
        if (projected) out.topFocus = projected;
        break;
      }
      case 'scheduleSummary': {
        const projected = projectScheduleSummary(decision.scheduleSummary);
        if (projected) out.scheduleSummary = projected;
        break;
      }
      case 'knowledgeBrief': {
        const projected = projectKnowledgeBrief(decision.knowledgeBrief);
        if (projected) out.knowledgeBrief = projected;
        break;
      }
      case 'healthSummary': {
        const projected = projectHealthSummary(decision.healthSummary);
        if (projected) out.healthSummary = projected;
        break;
      }
      case 'weatherSummary': {
        const projected = projectWeatherSummary(decision.weatherSummary);
        if (projected) out.weatherSummary = projected;
        break;
      }
      default:
        out[key] = decision[key];
    }
  }
  return out;
}
