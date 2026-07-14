import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toCloudSummary } from './src/privacy.js';
import * as pkg from './src/index.js';

const ALLOWED_KEYS = new Set([
  'date',
  'timezone',
  'topFocus',
  'decisions',
  'completeness',
  'scheduleSummary',
  'knowledgeBrief',
  'feedbackPrompt',
  'schemaVersion',
  'generatedAt',
  'healthSummary',
  'weatherSummary',
]);

const ALLOWED_HEALTH_SUMMARY_KEYS = new Set([
  'sleepMinutes',
  'hrvTrend',
  'activitySummary',
  'restingHeartRateTrend',
  'stressTrend',
  'dataCompleteness',
]);

const ALLOWED_WEATHER_SUMMARY_KEYS = new Set([
  'city',
  'conditions',
  'temperatureBand',
  'precipitationRisk',
]);

function syntheticDecision() {
  return {
    date: '2026-07-12',
    timezone: 'Asia/Shanghai',
    schemaVersion: 1,
    generatedAt: '2026-07-12T09:00:00.000Z',
    topFocus: { title: '恢复优先', why: '睡眠不足', confidence: 'medium' },
    decisions: [
      {
        category: 'movement',
        title: '低强度散步 30 分钟',
        action: '午后到公园慢走',
        why: '恢复优先',
        evidence: ['睡眠 5h', 'HRV 下降'],
        confidence: 'medium',
        suggestedTarget: { kind: 'goal', label: '30 分钟低强度活动' },
      },
    ],
    evidence: ['睡眠 5h'],
    completeness: 'partial',
    scheduleSummary: { blocks: [{ label: '会议', start: '10:00', end: '11:00' }] },
    knowledgeBrief: { title: '低强度散步的益处', excerpt: '有助恢复' },
    feedbackPrompt: '今天的建议有帮助吗？',
    healthSummary: {
      sleepMinutes: 300,
      hrvTrend: 'down',
      activitySummary: { steps: 4200 },
      restingHeartRateTrend: 'stable',
      stressTrend: 'up',
      dataCompleteness: 'partial',
      fastingGlucose: 92,
      hba1c: 5.4,
      ldlC: 118,
      rawSamples: [1, 2, 3],
      hrvSamples: [42, 45],
      sleepSamples: [{ minutes: 300 }],
    },
    weatherSummary: {
      city: 'Shanghai',
      conditions: 'rain',
      temperatureBand: 'mild',
      precipitationRisk: 'high',
      lat: 31.2304,
      lon: 121.4737,
      latitude: 31.23,
      longitude: 121.47,
      coordinates: { lat: 31.23, lon: 121.47 },
      geohash: 'wtw3sm0',
      stationId: 'CN-SH-001',
    },
    __privateNotes: 'should be dropped',
    lifeReason: { text: 'private' },
    profile: { name: 'A', dob: '1990-01-01' },
  };
}

test('toCloudSummary keeps only allow-listed top-level keys', () => {
  const summary = toCloudSummary(syntheticDecision());
  const actual = Object.keys(summary);
  for (const key of actual) {
    assert.ok(
      ALLOWED_KEYS.has(key),
      `top-level key "${key}" is not on the cloud allow-list; add it to the projection allow-list only after privacy review`
    );
  }
  assert.equal('lifeReason' in summary, false);
  assert.equal('profile' in summary, false);
  assert.equal('__privateNotes' in summary, false);
});

test('toCloudSummary removes rawSamples and per-sample arrays from healthSummary', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.ok(summary.healthSummary, 'healthSummary should be present');
  assert.equal('rawSamples' in summary.healthSummary, false);
  assert.equal('hrvSamples' in summary.healthSummary, false);
  assert.equal('sleepSamples' in summary.healthSummary, false);
});

test('toCloudSummary removes sensitive metabolic biomarkers', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.equal('fastingGlucose' in summary.healthSummary, false);
  assert.equal('hba1c' in summary.healthSummary, false);
  assert.equal('ldlC' in summary.healthSummary, false);
});

test('toCloudSummary healthSummary allow-list only', () => {
  const summary = toCloudSummary(syntheticDecision());
  for (const key of Object.keys(summary.healthSummary)) {
    assert.ok(
      ALLOWED_HEALTH_SUMMARY_KEYS.has(key),
      `healthSummary key "${key}" is not on the cloud allow-list`
    );
  }
});

test('toCloudSummary retains decision-safe health summaries', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.equal(summary.healthSummary.sleepMinutes, 300);
  assert.equal(summary.healthSummary.hrvTrend, 'down');
  assert.deepEqual(summary.healthSummary.activitySummary, { steps: 4200 });
});

test('toCloudSummary removes precise location from weatherSummary', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.ok(summary.weatherSummary, 'weatherSummary should be present');
  assert.equal('lat' in summary.weatherSummary, false);
  assert.equal('lon' in summary.weatherSummary, false);
  assert.equal('latitude' in summary.weatherSummary, false);
  assert.equal('longitude' in summary.weatherSummary, false);
  assert.equal('coordinates' in summary.weatherSummary, false);
  assert.equal('geohash' in summary.weatherSummary, false);
  assert.equal('stationId' in summary.weatherSummary, false);
});

test('toCloudSummary weatherSummary allow-list only, city-level retained', () => {
  const summary = toCloudSummary(syntheticDecision());
  for (const key of Object.keys(summary.weatherSummary)) {
    assert.ok(
      ALLOWED_WEATHER_SUMMARY_KEYS.has(key),
      `weatherSummary key "${key}" is not on the cloud allow-list`
    );
  }
  assert.equal(summary.weatherSummary.city, 'Shanghai');
  assert.equal(summary.weatherSummary.conditions, 'rain');
});

test('toCloudSummary preserves core decision metadata', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.equal(summary.date, '2026-07-12');
  assert.equal(summary.timezone, 'Asia/Shanghai');
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.generatedAt, '2026-07-12T09:00:00.000Z');
  assert.deepEqual(summary.topFocus, {
    title: '恢复优先',
    why: '睡眠不足',
    confidence: 'medium',
  });
  assert.equal(summary.completeness, 'partial');
  assert.equal(summary.feedbackPrompt, '今天的建议有帮助吗？');
});

test('toCloudSummary preserves decision cards without raw evidence leaks', () => {
  const summary = toCloudSummary(syntheticDecision());
  assert.equal(summary.decisions.length, 1);
  const [d] = summary.decisions;
  assert.equal(d.category, 'movement');
  assert.equal(d.title, '低强度散步 30 分钟');
  assert.deepEqual(d.evidence, ['睡眠 5h', 'HRV 下降']);
  assert.deepEqual(d.suggestedTarget, { kind: 'goal', label: '30 分钟低强度活动' });
});

test('toCloudSummary tolerates missing optional sections', () => {
  const summary = toCloudSummary({
    date: '2026-07-12',
    timezone: 'Asia/Shanghai',
    schemaVersion: 1,
    generatedAt: '2026-07-12T09:00:00.000Z',
    decisions: [],
    completeness: 'limited',
  });
  for (const key of Object.keys(summary)) {
    assert.ok(ALLOWED_KEYS.has(key), `unexpected key "${key}"`);
  }
  assert.equal(summary.date, '2026-07-12');
  assert.equal(summary.completeness, 'limited');
  assert.deepEqual(summary.decisions, []);
});

test('toCloudSummary is exported from package index', () => {
  assert.equal(typeof pkg.toCloudSummary, 'function');
});
