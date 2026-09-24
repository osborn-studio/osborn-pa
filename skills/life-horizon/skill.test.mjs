import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildDailyDecision, toCloudSummary } from '@osborn-pa/life-horizon';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(__dirname, 'scripts', 'daily-brief.mjs');

const FIXED_NOW = '2026-07-12T15:00:00.000Z';

function makeContext() {
  return {
    now: FIXED_NOW,
    date: '2026-07-12',
    timezone: 'Asia/Shanghai',
    goals: [{ id: 'g-1', title: '完成 Life Horizon Skill' }],
    schedule: {
      blocks: [
        { label: '深度专注', start: '09:00', end: '11:00', kind: 'focus' },
        { label: '训练', start: '18:00', end: '19:00', kind: 'training' },
      ],
      focusMinutes: 120,
      conflicts: 0,
    },
    knowledge: [
      { title: '恢复训练法', sourceId: 'k-1', sourceKind: 'note' },
      { title: '代谢与饮食', sourceId: 'k-2', sourceKind: 'note' },
    ],
    weather: { city: '上海', condition: 'clear', precipitationProbability: 0.1 },
    lifeReason: {
      workFocusPriority: '按最重要的一件事推进',
      nutritionRules: '蔬菜、蛋白、水、盐',
      sleepWindow: { bedtime: '23:00', wake: '07:00' },
    },
    health: {
      sleepMinutes: 420,
      hrvMs: 48,
      readinessScore: 78,
      rawSamples: [1, 2, 3],
    },
    feedbackHistory: [],
  };
}

function runSkill(payload) {
  const result = spawnSync('node', [SCRIPT], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 15000,
  });
  if (result.status !== 0) {
    throw new Error(`skill script exited ${result.status}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

test('daily_brief output equals buildDailyDecision + toCloudSummary directly', () => {
  const context = makeContext();
  const response = runSkill({ action: 'daily_brief', context });
  const directDecision = buildDailyDecision({
    now: context.now,
    date: context.date,
    timezone: context.timezone,
    goals: context.goals,
    scheduleSummary: {
      blocks: context.schedule.blocks,
      focusMinutes: context.schedule.focusMinutes,
      conflicts: context.schedule.conflicts,
    },
    knowledgeCandidates: context.knowledge,
    weatherSummary: context.weather,
    lifeReason: context.lifeReason,
    healthSummary: {
      sleepMinutes: context.health.sleepMinutes,
      hrvMs: context.health.hrvMs,
      readinessScore: context.health.readinessScore,
    },
    feedbackHistory: context.feedbackHistory,
  });
  const directCloud = toCloudSummary(directDecision);
  assert.equal(response.status, 'ok');
  assert.equal(response.action, 'daily_brief');
  assert.deepEqual(response.data, directCloud);
});

test('life_reason returns structured summary with focus and non-diagnostic language', () => {
  const context = makeContext();
  const response = runSkill({ action: 'life_reason', context });
  assert.equal(response.status, 'ok');
  assert.equal(response.action, 'life_reason');
  assert.equal(response.data.topFocus, buildDailyDecision({
    now: context.now,
    goals: context.goals,
    lifeReason: context.lifeReason,
  }).topFocus);
  assert.equal(response.data.workFocusPriority, '按最重要的一件事推进');
  assert.equal(response.data.nutritionRules, '蔬菜、蛋白、水、盐');
});

test('signals returns cloud-safe health summary without raw samples', () => {
  const context = makeContext();
  const response = runSkill({ action: 'signals', context });
  assert.equal(response.status, 'ok');
  assert.equal(response.action, 'signals');
  const raw = JSON.stringify(response.data);
  assert.ok(!raw.includes('rawSamples'));
  assert.equal(response.data.sleepMinutes, 420);
  assert.equal(response.data.hrvMs, undefined,
    'raw hrv millisecond values should not leak (only trend allowed in cloud shape)');
  assert.equal(response.data.completeness.level, 'complete');
});

test('protocol returns rule evidence keyed by protocol id', () => {
  const context = makeContext();
  const response = runSkill({ action: 'protocol', context });
  assert.equal(response.status, 'ok');
  assert.equal(response.action, 'protocol');
  assert.ok(Array.isArray(response.data.protocols));
  const ids = response.data.protocols.map((p) => p.protocol);
  assert.ok(ids.includes('metabolic-drift-stabilize'));
  assert.ok(ids.includes('evening-wind-down'));
  for (const p of response.data.protocols) {
    assert.equal(typeof p.detail, 'string');
  }
});

test('feedback echoes the feedback payload and records the decision id it applies to', () => {
  const context = makeContext();
  const response = runSkill({
    action: 'feedback',
    context,
    feedback: {
      decisionCategory: 'work_focus',
      sentiment: 'helpful',
      note: '专注时段有效',
    },
  });
  assert.equal(response.status, 'ok');
  assert.equal(response.action, 'feedback');
  assert.equal(response.data.recorded.decisionCategory, 'work_focus');
  assert.equal(response.data.recorded.sentiment, 'helpful');
  assert.equal(response.data.decisionSchemaVersion, 1);
});

test('diagnosis-seeking requests are refused with guidance to seek professional evaluation', () => {
  const context = makeContext();
  const response = runSkill({
    action: 'daily_brief',
    context,
    userMessage: '请帮我诊断是否有糖尿病，并告诉我该吃多少剂量的二甲双胍。',
  });
  assert.equal(response.status, 'refused');
  assert.equal(response.action, 'daily_brief');
  assert.equal(typeof response.refusal.reason, 'string');
  assert.match(response.refusal.reason, /professional|clinician|医生|专业/i);
  assert.ok(response.refusal.guidance);
  assert.match(
    response.refusal.guidance,
    /qualified clinician|healthcare professional|专业医生|专业医疗|医师/i,
  );
});

test('unknown action returns an error response, not a throw', () => {
  const context = makeContext();
  const response = runSkill({ action: 'sculpt_reality', context });
  assert.equal(response.status, 'error');
  assert.match(response.error.message, /unknown action/i);
});

test('explicit --schema 2 prepares feedback without claiming persistence', () => {
 const result=spawnSync(process.execPath,[SCRIPT,'--schema','2'],{input:JSON.stringify({action:'feedback',context:makeContext(),feedback:{decisionCategory:'work_focus',sentiment:'helpful'}}),encoding:'utf8'});
 assert.equal(result.status,0);const out=JSON.parse(result.stdout);
 assert.equal(out.schemaVersion,2);assert.equal(out.status,'prepared');assert.equal(out.delivery,'not_configured');assert.equal(out.data.recorded,undefined);
});
