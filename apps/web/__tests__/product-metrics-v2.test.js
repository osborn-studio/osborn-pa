import {it,expect} from 'vitest';
import {computeProductMetricsV2 as metrics,readMetricPages} from '../app/api/lib/services/product-metrics.js';
const captured=(id,t)=>({entity_id:id,event_type:'knowledge.captured',occurred_at:t});
const action=(id,t)=>({...captured(id,t),event_type:'knowledge.actionized'});
it('zero denominator unknown and legacy first capture never invented',()=>{
 expect(metrics([]).knowledge_funnel.rate).toBeNull();
 expect(metrics([captured('a','2026-09-01')]).knowledge_funnel).toMatchObject({captured:1,excluded:1,rate:null,status:'partial'});
});
it('deduplicates entities and uses proven first capture independent of order or later recapture',()=>{
 const rows=[captured('a','2026-09-08'),action('a','2026-09-08'),captured('a','2026-09-01'),captured('a','2026-09-01')];
 expect(metrics(rows,[],{firstCaptures:{a:'2026-09-01'},asOf:Date.parse('2026-09-20')}).knowledge_funnel).toMatchObject({captured:1,eligible:1,scored:1,rate:1});
 expect(metrics(rows,[],{firstCaptures:{a:'2026-08-31'},asOf:Date.parse('2026-09-20')}).knowledge_funnel.rate).toBe(0);
});
it('immature negative outcomes are pending; seven days use elapsed time through DST/leap day',()=>{
 expect(metrics([captured('a','2024-02-29')],[],{firstCaptures:{a:'2024-02-29'},asOf:Date.parse('2024-03-01')}).knowledge_funnel).toMatchObject({pending:1,rate:null});
 expect(metrics([captured('a','2026-03-01T08:00:00Z'),action('a','2026-03-08T08:00:00Z')],[],{firstCaptures:{a:'2026-03-01T08:00:00Z'},asOf:Date.parse('2026-04-01')}).knowledge_funnel.rate).toBe(1);
});
it('fetches beyond 1000 with stable keyset pages and marks cap partial',async()=>{
 const source=Array.from({length:1205},(_,i)=>({id:i+1}));
 const make=()=>{let after=0,limit=0;const q={order:()=>q,gt:(_,v)=>{after=v;return q;},limit:n=>{limit=n;return q;},then:r=>r({data:source.filter(x=>x.id>after).slice(0,limit)})};return q;};
 expect(await readMetricPages(make)).toEqual({rows:source,complete:true});
 expect((await readMetricPages(make,{maxRows:1000})).complete).toBe(false);
 expect((await readMetricPages(make,{maxRows:750})).complete).toBe(false);
});

it('invalid review dates are reported instead of becoming a valid denominator',()=>{
 expect(metrics([],[{created_at:'bad'}, {created_at:'2026-09-01',resolved_at:'2026-08-01'}]).review_response).toMatchObject({eligible:0,invalid:2,rate:null,status:'partial'});
});
