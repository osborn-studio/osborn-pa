import {buildDailyDecision,toCloudSummary} from '@osborn-pa/life-horizon';
const bounded=(v,min,max)=>typeof v==='number' && Number.isFinite(v) && v>=min && v<=max;
const integer=(v,min,max)=>Number.isInteger(v)&&bounded(v,min,max);
export function validatedSources(input={}) {
 const health={},weather={};
 const h=input.healthSummary||{},w=input.weather||{},schedule=input.schedule;
 if(bounded(h.sleepWindowMinutes,1,1440) && bounded(h.sleepMinutes,0,h.sleepWindowMinutes))health.sleepMinutes=h.sleepMinutes;
 // HRV has no registered device/source domain yet. Readiness alone is unknown.
 if(bounded(w.precipitationProbability,0,1))weather.precipitationProbability=w.precipitationProbability;
 const goals=Array.isArray(input.goals)?input.goals.filter(g=>typeof g?.title==='string' && g.title.trim() && g.title.length<=240):[];
 const knowledge=Array.isArray(input.knowledge)?input.knowledge.filter(k=>typeof k?.title==='string' && k.title.trim()):[];
 const validBlock=b=>b && typeof b.start==='string' && typeof b.end==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(b.start) && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(b.end) && bounded(Date.parse(b.end)-Date.parse(b.start),0,86400000);
 const supplied=Array.isArray(schedule?.blocks),blocks=supplied?schedule.blocks.filter(validBlock):[];
 const durations=blocks.filter(b=>b.kind==='focus').map(b=>(Date.parse(b.end)-Date.parse(b.start))/60000);
 const focus=bounded(schedule?.focusMinutes,0,1440)?schedule.focusMinutes:supplied&&blocks.length===schedule.blocks.length?durations.reduce((a,b)=>a+b,0):null;
 const status={health:Object.keys(health).length?'ready':'unavailable',weather:Object.keys(weather).length?'ready':'unavailable',schedule:!supplied?'unavailable':blocks.length===schedule.blocks.length?'ready':'partial',knowledge:Array.isArray(input.knowledge)?knowledge.length===input.knowledge.length?'ready':'partial':'unavailable'};
 return {health,weather,goals,knowledge,blocks,status,schedule:{eventCount:supplied?blocks.length:null,focusMinutes:focus,focusMinutesKind:focus===null?'unknown':'observed',conflicts:integer(schedule?.conflicts,0,10000)?schedule.conflicts:null,status:status.schedule}};
}
export function buildCloudSafeDecisionV2(input={}) {
 const s=validatedSources(input);
 const cloud=toCloudSummary(buildDailyDecision({now:input.now,date:input.date,timezone:input.timezone,goals:s.goals,knowledgeCandidates:s.knowledge,weatherSummary:s.weather,healthSummary:s.health,scheduleSummary:{blocks:s.blocks,...(s.schedule.focusMinutes!==null?{focusMinutes:s.schedule.focusMinutes}:{})}}));
 // Keep v1 untouched. Remove inferred block*60 evidence when duration is unknown.
 if(s.schedule.focusMinutes===null)for(const d of cloud.decisions)d.evidence=d.evidence.filter(e=>e.key!=='focusMinutes');
 const known=['health','schedule','knowledge'].filter(k=>s.status[k]==='ready').length;
 return {...cloud,schemaVersion:2,scheduleSummary:s.schedule,completeness:{level:known===3?'complete':known===2?'partial':'limited',sources:s.status}};
}
