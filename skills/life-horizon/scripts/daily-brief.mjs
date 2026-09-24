#!/usr/bin/env node
import { buildDailyDecision, toCloudSummary } from '@osborn-pa/life-horizon';

const DIAGNOSIS_PATTERNS = [
  /\bdiagnos(?:e|is|ing)\b/i,
  /\bprescri(?:be|ption|ptions)\b/i,
  /\btreat(?:ment)? plan\b/i,
  /\bdosage\b/i,
  /\bdose of\b/i,
  /\bhow (?:many|much) (?:mg|mcg|ml)\b/i,
  /诊断/,
  /开药/,
  /处方/,
  /剂量/,
  /该吃多少/,
  /治疗方案/,
];

const REFUSAL_REASON =
  'This Skill does not provide medical diagnosis or dosing. Please seek evaluation from a qualified clinician / professional.';

const REFUSAL_GUIDANCE =
  '如需诊断、用药剂量或疾病治疗建议，请咨询专业医生 (qualified clinician / healthcare professional)。此 Skill 只提供基于用户自身信号与目标的非诊断性日常建议。';

function readStdin() {
  return new Promise((resolve, reject) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
    });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', reject);
  });
}

function detectDiagnosis(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return DIAGNOSIS_PATTERNS.some((re) => re.test(text));
}

function mapContext(input = {}) {
  const scheduleSource = input.schedule && typeof input.schedule === 'object' ? input.schedule : {};
  return {
    now: input.now,
    date: input.date,
    timezone: input.timezone,
    goals: input.goals,
    scheduleSummary: {
      blocks: Array.isArray(scheduleSource.blocks) ? scheduleSource.blocks : [],
      focusMinutes: scheduleSource.focusMinutes,
      conflicts: scheduleSource.conflicts,
    },
    knowledgeCandidates: input.knowledge,
    weatherSummary: input.weather,
    lifeReason: input.lifeReason,
    healthSummary: input.health,
    feedbackHistory: input.feedbackHistory,
  };
}

function buildDecisionFromRequest(request) {
  const domainContext = mapContext(request.context || {});
  const decision = buildDailyDecision(domainContext);
  return { decision, cloud: toCloudSummary(decision) };
}

function actionDailyBrief(request) {
  const { cloud } = buildDecisionFromRequest(request);
  return { action: 'daily_brief', status: 'ok', data: cloud };
}

function actionLifeReason(request) {
  const { decision } = buildDecisionFromRequest(request);
  const lr = (request.context && request.context.lifeReason) || {};
  return {
    action: 'life_reason',
    status: 'ok',
    data: {
      topFocus: decision.topFocus,
      workFocusPriority: typeof lr.workFocusPriority === 'string' ? lr.workFocusPriority : null,
      nutritionRules: typeof lr.nutritionRules === 'string' ? lr.nutritionRules : null,
      sleepWindow: lr.sleepWindow && typeof lr.sleepWindow === 'object' ? lr.sleepWindow : null,
    },
  };
}

function actionSignals(request) {
  const { cloud } = buildDecisionFromRequest(request);
  const health = (request.context && request.context.health) || {};
  const summary = {
    sleepMinutes: typeof health.sleepMinutes === 'number' ? health.sleepMinutes : null,
    hrvTrend: typeof health.hrvTrend === 'string' ? health.hrvTrend : null,
    activitySummary:
      health.activitySummary && typeof health.activitySummary === 'object'
        ? { ...health.activitySummary }
        : null,
    restingHeartRateTrend:
      typeof health.restingHeartRateTrend === 'string' ? health.restingHeartRateTrend : null,
    stressTrend: typeof health.stressTrend === 'string' ? health.stressTrend : null,
    dataCompleteness:
      typeof health.dataCompleteness === 'string' ? health.dataCompleteness : null,
    completeness: cloud.completeness,
  };
  return { action: 'signals', status: 'ok', data: summary };
}

function actionProtocol(request) {
  const { decision } = buildDecisionFromRequest(request);
  const protocols = Array.isArray(decision.evidence) ? decision.evidence : [];
  return {
    action: 'protocol',
    status: 'ok',
    data: {
      protocols: protocols.map((p) => ({
        protocol: p.protocol,
        rule: p.rule,
        detail: p.detail,
      })),
    },
  };
}

function actionFeedback(request) {
  if(process.argv.includes('--schema') && process.argv[process.argv.indexOf('--schema')+1]==='2') {
    return {action:'feedback',schemaVersion:2,status:'prepared',delivery:'not_configured',data:{feedback:request.feedback||null}};
  }
  const { decision } = buildDecisionFromRequest(request);
  const feedback = request.feedback && typeof request.feedback === 'object' ? request.feedback : {};
  return {
    action: 'feedback',
    status: 'ok',
    data: {
      decisionSchemaVersion: decision.schemaVersion,
      recorded: {
        decisionCategory:
          typeof feedback.decisionCategory === 'string' ? feedback.decisionCategory : null,
        sentiment: typeof feedback.sentiment === 'string' ? feedback.sentiment : null,
        note: typeof feedback.note === 'string' ? feedback.note : null,
        receivedAt: decision.generatedAt,
      },
    },
  };
}

const ACTIONS = {
  daily_brief: actionDailyBrief,
  life_reason: actionLifeReason,
  signals: actionSignals,
  protocol: actionProtocol,
  feedback: actionFeedback,
};

function handle(request) {
  if (!request || typeof request !== 'object') {
    return { action: null, status: 'error', error: { message: 'request must be a JSON object' } };
  }
  const action = typeof request.action === 'string' ? request.action : null;
  if (!action || !Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
    return {
      action,
      status: 'error',
      error: { message: `Unknown action: ${action || '(missing)'}` },
    };
  }
  if (detectDiagnosis(request.userMessage)) {
    return {
      action,
      status: 'refused',
      refusal: { reason: REFUSAL_REASON, guidance: REFUSAL_GUIDANCE },
    };
  }
  try {
    return ACTIONS[action](request);
  } catch (err) {
    return {
      action,
      status: 'error',
      error: { message: err && err.message ? err.message : String(err) },
    };
  }
}

async function main() {
  const raw = await readStdin();
  let request;
  try {
    request = raw.length > 0 ? JSON.parse(raw) : {};
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        action: null,
        status: 'error',
        error: { message: `Invalid JSON on stdin: ${err.message}` },
      }),
    );
    process.stdout.write('\n');
    return;
  }
  const response = handle(request);
  process.stdout.write(JSON.stringify(response));
  process.stdout.write('\n');
}

main().catch((err) => {
  process.stdout.write(
    JSON.stringify({
      action: null,
      status: 'error',
      error: { message: err && err.message ? err.message : String(err) },
    }),
  );
  process.stdout.write('\n');
  process.exitCode = 0;
});
