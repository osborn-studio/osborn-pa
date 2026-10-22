import {describe,it,expect} from 'vitest';
import {errors,spendLimitMessage} from '../components/knowledge/useMachineAnalysis.js';
import {BRAIN_ANALYSIS_METER} from '../app/api/lib/llm/admission.js';
import {SPEND_METERS} from '../app/api/lib/llm/spend.js';
describe('Brain analysis allowance copy',()=>{
 it('names the cumulative limit the server sent',()=>{
  expect(spendLimitMessage(50_000_000)).toBe('Brain 分析额度已用完（累计 50 元）。');
  expect(spendLimitMessage(300_000_000)).toBe('Brain 分析额度已用完（累计 300 元）。');
  expect(spendLimitMessage(1_500_000)).toBe('Brain 分析额度已用完（累计 1.5 元）。');
  for(const bad of [undefined,null,0,-1,'50'])expect(spendLimitMessage(bad)).toBe('Brain 分析额度已用完（累计额度，不会自动重置）。');
 });
 it('has copy for the other admission refusals and the meter is a known one',()=>{
  expect(errors.SPEND_LIMIT_MISSING).toBeTruthy();expect(errors.BRAIN_BOUND_MISSING).toBeTruthy();
  expect(SPEND_METERS).toContain(BRAIN_ANALYSIS_METER);
 });
});
