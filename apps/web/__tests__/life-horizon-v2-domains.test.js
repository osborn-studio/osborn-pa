import {it,expect} from 'vitest';
import {validatedSources,buildCloudSafeDecisionV2} from '../lib/life-horizon-v2-adapter.js';
it('unknown domains and readiness alone cannot imply healthy recovery',()=>{
 const s=validatedSources({healthSummary:{sleepMinutes:-1,hrvMs:999,readinessScore:90},weather:{precipitationProbability:2}});
 expect(s.health).toEqual({});expect(s.weather).toEqual({});expect(s.status.health).toBe('unavailable');
});
it('zero sleep is an observation only in a declared window',()=>{
 expect(validatedSources({healthSummary:{sleepMinutes:0}}).health).toEqual({});
 expect(validatedSources({healthSummary:{sleepMinutes:0,sleepWindowMinutes:1440}}).health.sleepMinutes).toBe(0);
});
it('schedule time is measured across offsets, never assumed per block',()=>{
 expect(validatedSources({}).schedule).toMatchObject({eventCount:null,focusMinutes:null,conflicts:null});
 expect(validatedSources({schedule:{blocks:[]}}).schedule).toMatchObject({eventCount:0,focusMinutes:0,status:'ready'});
 expect(validatedSources({schedule:{blocks:[{kind:'focus',start:'09:00',end:'10:00'}]}}).schedule).toMatchObject({focusMinutes:null,status:'partial'});
 expect(validatedSources({schedule:{blocks:[{kind:'focus',start:'2026-03-08T01:30:00-08:00',end:'2026-03-08T03:30:00-07:00'}]}}).schedule.focusMinutes).toBe(60);
});
it('v2 adapter is explicit and does not imply complete from nonempty junk',()=>{
 const r=buildCloudSafeDecisionV2({now:'2026-09-24T00:00:00Z',healthSummary:{anything:true},knowledge:[{}],schedule:{blocks:[{}]}});
 expect(r.schemaVersion).toBe(2);expect(r.completeness.level).toBe('limited');expect(r.scheduleSummary.focusMinutes).toBeNull();
});
