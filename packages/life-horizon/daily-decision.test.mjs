import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildDailyDecision, normalizeDailyContext } from './src/index.js';

const FIXED_CLOCK = () => new Date('2026-07-12T15:30:00.000Z');

const FORBIDDEN_DIAGNOSTIC_TERMS = [
  '诊断',
  '疾病',
  '治疗',
  '药物',
  '处方',
  '剂量',
  '毫克',
  'mg',
  '补充剂',
  '综合征',
  '症候群',
  'diagnose',
  'disease',
  'prescription',
];

const REQUIRED_DECISION_CATEGORIES = [
  'work_focus',
  'training_recovery',
  'nutrition_metabolic',
  'sleep_evening',
];

function baseContext(overrides = {}) {
  const context = normalizeDailyContext({
    date: '2026-07-12',
    timezone: 'America/Los_Angeles',
    goals: [{ id: 'g1', title: '完成 Today 稳定发布' }],
    schedule: {
      blocks: [
        { start: '09:00', end: '11:00', title: 'Focus block' },
        { start: '14:00', end: '15:00', title: 'Team sync' },
      ],
      focusMinutes: 180,
      conflicts: 0,
    },
    knowledge: [{ id: 'k1', title: '合成候选知识' }],
    weather: { summary: 'clear', precipitationProbability: 0.05 },
    lifeReason: {
      wakeAnchor: '06:30',
      sleepWindow: { start: '22:30', end: '06:30' },
      workFocusPriority: '深度写作',
      trainingBaseline: '每周 3 次力量 + 2 次有氧',
      nutritionRules: '蔬菜、盐、水、蛋白质、乳制品/替代品、抗性淀粉',
    },
    health: {
      sleepMinutes: 450,
      hrvMs: 62,
      restingHeartRate: 54,
      readinessScore: 78,
    },
    feedbackHistory: [],
  });
  return { ...context, ...overrides };
}

function assertFourFixedCategories(decision) {
  const categories = decision.decisions.map((d) => d.category);
  assert.deepEqual(categories.sort(), [...REQUIRED_DECISION_CATEGORIES].sort());
  assert.equal(decision.decisions.length, 4);
  for (const d of decision.decisions) {
    assert.equal(typeof d.title, 'string');
    assert.equal(typeof d.action, 'string');
    assert.equal(typeof d.why, 'string');
    assert.ok(Array.isArray(d.evidence));
    assert.equal(typeof d.confidence, 'number');
    assert.ok(d.suggestedTarget && typeof d.suggestedTarget === 'object');
  }
}

function assertNonDiagnosticCopy(decision) {
  const surfaces = [
    decision.topFocus,
    decision.knowledgeBrief,
    decision.feedbackPrompt,
    ...decision.decisions.flatMap((d) => [d.title, d.action, d.why]),
  ];
  for (const surface of surfaces) {
    assert.equal(typeof surface, 'string');
    for (const term of FORBIDDEN_DIAGNOSTIC_TERMS) {
      assert.ok(
        !surface.includes(term),
        `expected copy to avoid forbidden diagnostic term "${term}", got: ${surface}`,
      );
    }
  }
}

test('buildDailyDecision returns schema with four fixed decision categories', () => {
  const decision = buildDailyDecision({ ...baseContext(), now: FIXED_CLOCK() });

  assert.equal(decision.schemaVersion, 1);
  assert.equal(decision.date, '2026-07-12');
  assert.equal(decision.generatedAt, '2026-07-12T15:30:00.000Z');
  assert.equal(typeof decision.topFocus, 'string');
  assert.ok(Array.isArray(decision.evidence));
  assert.ok(decision.completeness && typeof decision.completeness === 'object');
  assert.ok(decision.scheduleSummary && typeof decision.scheduleSummary === 'object');
  assert.equal(typeof decision.knowledgeBrief, 'string');
  assert.equal(typeof decision.feedbackPrompt, 'string');
  assertFourFixedCategories(decision);
});

test('short sleep and low HRV drive recovery-biased training decision', () => {
  const context = baseContext();
  context.healthSummary = {
    sleepMinutes: 320,
    hrvMs: 28,
    restingHeartRate: 68,
    readinessScore: 42,
  };
  const decision = buildDailyDecision({ ...context, now: FIXED_CLOCK() });

  const training = decision.decisions.find((d) => d.category === 'training_recovery');
  assert.ok(training, 'training_recovery decision must exist');
  assert.equal(training.suggestedTarget.intensity, 'recovery');
  assert.match(training.action, /恢复|轻/);
  assert.ok(
    training.evidence.some((e) => e.kind === 'data' && /sleepMinutes|hrvMs/.test(e.key)),
    'training decision must cite sleep or HRV as data evidence',
  );
  assert.ok(
    training.evidence.some((e) => e.kind === 'rule'),
    'training decision must include rule inference evidence',
  );

  const sleep = decision.decisions.find((d) => d.category === 'sleep_evening');
  assert.match(sleep.action, /提前|早/);

  assertFourFixedCategories(decision);
  assertNonDiagnosticCopy(decision);
});

test('rain day substitutes indoor training protocol', () => {
  const context = baseContext();
  context.weatherSummary = {
    summary: 'rain',
    precipitationProbability: 0.85,
    condition: 'rain',
  };
  const decision = buildDailyDecision({ ...context, now: FIXED_CLOCK() });

  const training = decision.decisions.find((d) => d.category === 'training_recovery');
  assert.ok(training);
  assert.equal(training.suggestedTarget.location, 'indoor');
  assert.match(training.action, /室内|改到室内|替代/);
  assert.ok(
    training.evidence.some((e) => e.kind === 'rule' && /rain|indoor/i.test(e.protocol || '')),
    'training decision must cite the rain-day indoor protocol',
  );

  assertNonDiagnosticCopy(decision);
});

test('limited or missing signals produce reduced-completeness fallback decision', () => {
  const context = baseContext();
  context.healthSummary = {};
  context.scheduleSummary = { blocks: [] };
  context.knowledgeCandidates = [];
  const decision = buildDailyDecision({ ...context, now: FIXED_CLOCK() });

  assert.equal(decision.completeness.level, 'limited');
  assert.match(decision.completeness.label, /依据有限/);
  assertFourFixedCategories(decision);
  for (const d of decision.decisions) {
    assert.ok(d.confidence <= 0.5, `${d.category} confidence must be low under limited data`);
    assert.ok(
      d.evidence.some((e) => e.kind === 'fallback'),
      `${d.category} must mark fallback evidence when inputs are limited`,
    );
  }
  assertNonDiagnosticCopy(decision);
});

test('all user-facing copy is non-diagnostic across categories', () => {
  const decision = buildDailyDecision({ ...baseContext(), now: FIXED_CLOCK() });
  assertNonDiagnosticCopy(decision);
});

test('decisions are pure and deterministic when clock is injected', () => {
  const context = baseContext();
  const a = buildDailyDecision({ ...context, now: FIXED_CLOCK() });
  const b = buildDailyDecision({ ...context, now: FIXED_CLOCK() });
  assert.deepEqual(a, b);
});

test('generatedAt derives from injected timestamp when now is a number', () => {
  const decision = buildDailyDecision({
    ...baseContext(),
    now: Date.UTC(2026, 6, 12, 15, 30, 0),
  });
  assert.equal(decision.generatedAt, '2026-07-12T15:30:00.000Z');
});
