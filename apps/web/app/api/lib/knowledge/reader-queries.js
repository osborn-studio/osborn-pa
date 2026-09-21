import { COVERAGE_SCORING_IDENTITY } from './article-quality/coverage.js';
import { isCurrentCoverageScore } from './article-quality/coverage-validity.js';
import { isCurrentValidScore, SCORING_IDENTITY } from './article-quality/index.js';
import { isCalendarDate } from './calendar-date.js';
// Normalize timezone while retaining the six-digit PostgreSQL ordering key.
export function cursorTime(value) {
  const match=typeof value==='string' && value.match(/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/);
  const instant=new Date(value);
  if (!Number.isFinite(instant.getTime())) throw new Error('INVALID_STORED_TIME');
  return instant.toISOString().slice(0,19)+'.'+(match?.[1]??'').padEnd(6,'0')+'Z';
}
const ITEM_FIELDS='id,canonical_id,title_norm,url_norm,channel,first_seen_at,current_revision_id,identity_state,saved_url_id,row_version,removed_at';
const take = async query => { const {data,error}=await query; if(error) throw new Error('KNOWLEDGE_QUERY_FAILED'); return data; };

/** Every query is explicitly user-scoped, including service-role lookups. */
export function createReaderQueries(database,userId) {
  if(!userId) throw new Error('Knowledge queries require authenticated identity');
  const owned=table=>database.from(table).select('*').eq('user_id',userId);
  return {
    async list({cursor=null,limit=30,date=null}={}) {
      if(!Number.isInteger(limit)||limit<1||limit>50) throw new Error('INVALID_LIMIT');
      if(date!==null) {
        if(!isCalendarDate(date)) throw new Error('INVALID_DATE');
        let after=null;
        if(cursor) {
          let anchor;try {if(cursor.length>1500)throw new Error();anchor=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));}catch{throw new Error('CURSOR_EXPIRED');}
          if(!anchor||anchor.user!==userId||anchor.version!==1||anchor.date!==date||!Number.isFinite(anchor.expires)||anchor.expires<Date.now()||typeof anchor.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(anchor.id))throw new Error('CURSOR_EXPIRED');
          after=anchor.id;
        }
        const rows=await take(database.rpc('knowledge_collected_on',{p_user:userId,p_date:date,p_limit:limit+1,p_after:after}));
        const items=rows.slice(0,limit).map(row=>Object.fromEntries(ITEM_FIELDS.split(',').map(key=>[key,row[key]])));
        return {items,next_cursor:rows.length>limit?Buffer.from(JSON.stringify({user:userId,version:1,date,id:items.at(-1).id,expires:Date.now()+86400000})).toString('base64url'):null};
      }
      let query=database.from('content_item').select(ITEM_FIELDS).eq('user_id',userId).is('removed_at',null);
      if(cursor) {
        let anchor;
        try { if(cursor.length>1500) throw new Error(); anchor=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')); } catch { throw new Error('CURSOR_EXPIRED'); }
        if(!anchor||typeof anchor!=='object'||Array.isArray(anchor)||anchor.user!==userId||anchor.version!==1||anchor.scope!=='collection'||!Number.isFinite(anchor.expires)||anchor.expires<Date.now()
          || typeof anchor.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(anchor.id)
          || typeof anchor.time!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(anchor.time)||!Number.isFinite(Date.parse(anchor.time))
          ||new Date(anchor.time).toISOString().slice(0,19)!==anchor.time.slice(0,19)) throw new Error('CURSOR_EXPIRED');
        query=query.or(`first_seen_at.lt.${anchor.time},and(first_seen_at.eq.${anchor.time},id.lt.${anchor.id})`);
      }
      const rows=await take(query.order('first_seen_at',{ascending:false}).order('id',{ascending:false}).limit(limit+1));
      const items=rows.slice(0,limit); const last=items.at(-1);
      return {items,next_cursor:rows.length>limit?Buffer.from(JSON.stringify({user:userId,version:1,scope:'collection',time:cursorTime(last.first_seen_at),id:last.id,expires:Date.now()+86400000})).toString('base64url'):null};
    },
    async item(id) {
      const item=await take(database.from('content_item').select(ITEM_FIELDS).eq('user_id',userId).eq('id',id).is('removed_at',null).maybeSingle());
      if(!item) return null;
      const [revision,reader,values,scores,legacy,coverageScores]=await Promise.all([
        item.current_revision_id?take(owned('knowledge_content_revision').eq('item_id',id).eq('id',item.current_revision_id).maybeSingle()):null,
        take(owned('knowledge_reader_state').eq('item_id',id).maybeSingle()),
        take(owned('knowledge_value_feedback').eq('item_id',id)),
        item.current_revision_id?take(owned('knowledge_rule_score').eq('revision_id',item.current_revision_id).eq('engine_hash',SCORING_IDENTITY.engine_hash).eq('config_hash',SCORING_IDENTITY.config_hash).eq('normalization_version',SCORING_IDENTITY.normalization_version).order('created_at',{ascending:false}).limit(1)):[],
        item.saved_url_id?take(database.from('saved_urls').select('id,title,content,source_type,author').eq('user_id',userId).eq('id',item.saved_url_id).maybeSingle()):null,
        item.current_revision_id?take(owned('knowledge_rule_score').eq('revision_id',item.current_revision_id).eq('engine_hash',COVERAGE_SCORING_IDENTITY.engine_hash).eq('config_hash',COVERAGE_SCORING_IDENTITY.config_hash).eq('normalization_version',COVERAGE_SCORING_IDENTITY.normalization_version).order('created_at',{ascending:false}).limit(1)):[],
      ]);
      const stored=scores[0]??null;
      const snapshot=stored?.result_snapshot ?? stored;
      let score=snapshot?{...snapshot,current_valid:isCurrentValidScore(snapshot,revision)}:null;
      const coverage=coverageScores[0]?.result_snapshot;
      if(score?.current_valid!==true && isCurrentCoverageScore(coverage,revision)) score={...coverage,coverage_current:true,current_valid:false};
      if(score?.current_valid!==true && score?.coverage_current!==true && !revision?.body_text?.trim()) score={score:null,current_valid:false,coverage_current:false,scoring_state:'waiting_body'};
      return {item:{...item,title:legacy?.title||item.title_norm||item.url_norm||'未命名资料'},revision,reader,values,score,
        legacy_body:!revision&&legacy?.content?{text:legacy.content,provenance:'legacy_unverified',extraction_state:'unknown'}:null};
    },
  };
}
