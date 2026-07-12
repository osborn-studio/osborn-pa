import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeDailyContext } from './src/index.js';

test('normalizeDailyContext strips raw health samples and preserves summary', () => {
  const value = normalizeDailyContext({ health: { sleepMinutes: 402, rawSamples: [41] } });
  assert.equal(value.healthSummary.sleepMinutes, 402);
  assert.equal('rawSamples' in value.healthSummary, false);
});

test('normalizeDailyContext exposes the full public context surface', () => {
  const value = normalizeDailyContext({
    date: '2026-07-12',
    timezone: 'America/Los_Angeles',
    goals: [{ id: 'g1', title: 'Ship Today' }],
    schedule: { blocks: [{ start: '09:00', end: '10:00', title: 'Focus' }] },
    knowledge: [{ id: 'k1', title: 'Synthetic candidate' }],
    weather: { summary: 'clear' },
    lifeReason: { statement: 'clarity over chaos' },
    health: { sleepMinutes: 402, hrvMs: 55, rawSamples: [1, 2, 3] },
    feedbackHistory: [{ decisionId: 'd1', signal: 'up' }],
  });

  const expected = [
    'date',
    'timezone',
    'goals',
    'scheduleSummary',
    'knowledgeCandidates',
    'weatherSummary',
    'lifeReason',
    'healthSummary',
    'feedbackHistory',
  ];
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
  assert.equal(value.healthSummary.sleepMinutes, 402);
  assert.equal(value.healthSummary.hrvMs, 55);
  assert.equal('rawSamples' in value.healthSummary, false);
});

test('normalizeDailyContext rejects nested per-sample arrays inside health', () => {
  const value = normalizeDailyContext({
    health: {
      sleepMinutes: 380,
      hrvSamples: [40, 42, 44],
      heartRateSamples: [60, 62],
      glucoseSamples: [90, 95],
    },
  });
  assert.equal('hrvSamples' in value.healthSummary, false);
  assert.equal('heartRateSamples' in value.healthSummary, false);
  assert.equal('glucoseSamples' in value.healthSummary, false);
  assert.equal(value.healthSummary.sleepMinutes, 380);
});
