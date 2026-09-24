import { describe, it, expect } from 'vitest';
import { isEnergyValue, summarizeEnergySamples } from '../lib/data-domains.js';
import { buildEnergyMatrix } from '../components/review/logic.js';

describe('strict energy domain', () => {
  it.each([null, undefined, '', '5', false, true, NaN, Infinity, -1, 11, 0.5])('rejects %s', value => {
    expect(isEnergyValue(value)).toBe(false);
  });
  it('retains genuine zero without treating invalid samples as zero', () => {
    expect(summarizeEnergySamples([0, 10, null, '2'])).toEqual({ mean: 5, valid: 2, invalid: 2 });
    expect(summarizeEnergySamples([false])).toEqual({ mean: null, valid: 0, invalid: 1 });
    expect(buildEnergyMatrix([{ kind: 'energy', date: '2026-09-24', value: null }, { kind: 'energy', date: '2026-09-24', value: 10 }])).toEqual({ energy: { '2026-09-24': 10 } });
    expect(buildEnergyMatrix([{ kind: 'energy', date: '2026-09-24', value: 0 }])).toEqual({ energy: { '2026-09-24': 0 } });
  });
});
