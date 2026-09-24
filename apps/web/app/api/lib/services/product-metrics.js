export function computeKnowledgeFunnel(events) {
  const captured = events.filter((event) => event.event_type === "knowledge.captured");
  const captureTimes = new Map(captured.map((event) => [event.entity_id, Date.parse(event.occurred_at)]));
  const actionized7d = new Set(events.filter((event) => {
    if (event.event_type !== "knowledge.actionized") return false;
    const started = captureTimes.get(event.entity_id);
    const elapsed = Date.parse(event.occurred_at) - started;
    return started !== undefined && elapsed >= 0 && elapsed <= 7 * 86_400_000;
  }).map((event) => event.entity_id)).size;
  return {
    captured: captured.length,
    actionized_7d: actionized7d,
    rate: captured.length ? actionized7d / captured.length : 0,
  };
}

export function computeProductMetrics(events, reviews = []) {
  const module_events = {};
  const source_channels = {};
  for (const event of events) {
    module_events[event.event_type] = (module_events[event.event_type] || 0) + 1;
    if (event.source_channel) source_channels[event.source_channel] = (source_channels[event.source_channel] || 0) + 1;
  }
  const resolved = reviews.filter((review) => review.resolved_at).length;
  return {
    module_events,
    knowledge_funnel: computeKnowledgeFunnel(events),
    review_response: {
      created: reviews.length,
      resolved,
      rate: reviews.length ? resolved / reviews.length : 0,
    },
    source_channels,
  };
}

// v2 never assumes that the earliest row of a window is the first capture.
export function computeProductMetricsV2(events, reviews=[], {firstCaptures={}, complete=true, asOf=Date.now()}={}) {
  const entities=new Set(),actions=new Map(),seen=new Set();let invalid=0;
  for(const e of events) {
    if(!e || !['knowledge.captured','knowledge.actionized'].includes(e.event_type))continue;
    const key=e.id ?? JSON.stringify([e.event_type,e.entity_id,e.occurred_at]);if(seen.has(key))continue;seen.add(key);
    if(!e.entity_id||!Number.isFinite(Date.parse(e.occurred_at))||Date.parse(e.occurred_at)>asOf){invalid++;continue;}
    if(e.event_type==='knowledge.captured')entities.add(e.entity_id);
    if(e.event_type==='knowledge.actionized'){const times=actions.get(e.entity_id)||[];times.push(Date.parse(e.occurred_at));actions.set(e.entity_id,times);}
  }
  let eligible=0,scored=0,excluded=0,pending=0;
  for(const id of entities) {
    const start=Date.parse(firstCaptures[id]);
    if(!Number.isFinite(start)){excluded++;continue;}
    eligible++;
    const action=(actions.get(id)||[]).some(t=>t>=start && t-start<=7*86400000);
    if(action)scored++;
    else if(asOf-start<7*86400000)pending++;
  }
  const validReviews=reviews.filter(r=>r && Number.isFinite(Date.parse(r.created_at)) && Date.parse(r.created_at)<=asOf && (!r.resolved_at || Number.isFinite(Date.parse(r.resolved_at)) && Date.parse(r.resolved_at)>=Date.parse(r.created_at) && Date.parse(r.resolved_at)<=asOf));
  const resolved=validReviews.filter(r=>r.resolved_at).length;
  return {metricsVersion:2,knowledge_funnel:{captured:entities.size,eligible,scored,excluded,invalid,pending,rate:eligible-pending?scored/(eligible-pending):null,status:complete&&!excluded&&!invalid&&!pending?'ready':'partial'},review_response:{eligible:validReviews.length,scored:resolved,invalid:reviews.length-validReviews.length,excluded:0,rate:validReviews.length?resolved/validReviews.length:null,status:complete&&validReviews.length===reviews.length?'ready':'partial'},coverage:{complete,first_capture_proven:entities.size-excluded}};
}

export async function readMetricPages(makeQuery,{pageSize=500,maxRows=10000}={}) {
 const rows=[];let after=null;
 while(rows.length<maxRows) {
  const take=Math.min(pageSize,maxRows-rows.length);
  let query=makeQuery().order('id',{ascending:true}).limit(take);
  if(after!==null)query=query.gt('id',after);
  const {data,error}=await query;if(error||!Array.isArray(data))throw Error('metrics_unavailable');
  if(!data.length)return {rows,complete:true};
  const next=data.at(-1).id;if(next==null||next===after||typeof next==='number'&&!Number.isSafeInteger(next))throw Error('metrics_unavailable');
  rows.push(...data);after=next;
  if(data.length<take)return {rows,complete:true};
 }
 return {rows,complete:false};
}
