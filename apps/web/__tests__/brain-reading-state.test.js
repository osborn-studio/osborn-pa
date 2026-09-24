import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {initial,reduce} from '../app/api/lib/brain-reading/state.js';
const now='2026-09-24T04:00:00.000Z',body='a'.repeat(64);
const ev=(type,target,value,revision=0)=>({event_id:randomUUID(),epoch:1,runtime_generation:1,type,target,value,expected_revision:revision,plan_id:type.startsWith('article_')?randomUUID():null});
it('article value and completion do not infer topic interest; no passive event',()=>{
 const original=initial();let x=reduce(original,ev('article_value',body,'useful'),now);
 expect(x.state.profile).toEqual(original.profile);expect(x.state.presentation).toEqual(original.presentation);
 x=reduce(x.state,ev('article_completed',body,true),now);expect(x.state.profile.revision).toBe(0);expect(x.state.presentation.completed_hashes).toEqual([body]);
 expect(()=>reduce(original,ev('opened',body,true),now)).toThrow('INVALID_INPUT');
});
it('CAS, explicit question expiry, source blocks and field-specific undo',()=>{
 const e=ev('topic_set','ai-engineering','more');const a=reduce(initial(),e,now);
 expect(()=>reduce(a.state,ev('topic_set','ai-engineering','less'),now)).toThrow('REVISION_CONFLICT');
 const b=reduce(a.state,ev('topic_set','investment-research','less',1),now);
 const undone=reduce(b.state,ev('undo',e.event_id,null,2),now,a.record);
 expect(undone.state.profile.topics.find(x=>x.topic_id==='ai-engineering').value).toBe('neutral');
 const changed=reduce(a.state,ev('topic_set','ai-engineering','less',1),now);
 expect(()=>reduce(changed.state,ev('undo',e.event_id,null,2),now,a.record)).toThrow('UNDO_CONFLICT');
 expect(()=>reduce(a.state,{...e,epoch:0},now)).toThrow();
});
it('questions retain exact explicit text but expire; invalid fields and oversized inputs reject',()=>{
 const q=ev('question_set',randomUUID(),{text:'研究 agent',keywords:['agent'],topic_ids:[],expires_at:'2026-10-08T04:00:00.000Z',deadline:null,time_sensitive:false});
 expect(reduce(initial(),q,now).state.profile.questions[0].created_at).toBe(now);
 expect(()=>reduce(initial(),{...q,value:{...q.value,expires_at:now}},now)).toThrow('EXPIRY_REQUIRED');
 expect(()=>reduce(initial(),{...q,owner:'other'},now)).toThrow('INVALID_INPUT');
 expect(()=>reduce(initial(),{...q,value:{...q.value,keywords:['a'.repeat(129)]}},now)).toThrow('INVALID_INPUT');
});
