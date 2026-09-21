import { scoreAvailableArticleRevision, COVERAGE_SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/coverage.js';
import { describe, it, expect } from 'vitest';
import { scoreArticleRevision, SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/index.js';
import { createReaderQueries } from '../app/api/lib/knowledge/reader-queries.js';
const own='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function database(overrides={}) {
  const tables={content_item:[{id:own,user_id:'a',removed_at:null,current_revision_id:'rev-a',saved_url_id:'saved-a'},
    {id:other,user_id:'b',removed_at:null,current_revision_id:'rev-b',saved_url_id:'saved-b'}],
    knowledge_content_revision:[{id:'rev-a',item_id:own,user_id:'a',body_text:'own article',extraction_state:'complete'},
      {id:'rev-b',item_id:other,user_id:'b',body_text:'private article'}],
    saved_urls:[{id:'saved-a',user_id:'a',title:'Own title',content:'legacy body'},{id:'saved-b',user_id:'b',content:'private legacy'}],
    knowledge_rule_score:[{user_id:'a',revision_id:'rev-a',score:110,...SCORING_IDENTITY,engine_hash:'shadow'},{user_id:'a',revision_id:'old-rev',score:110,...SCORING_IDENTITY},{user_id:'a',revision_id:'rev-a',score:80,...SCORING_IDENTITY}],
    knowledge_reader_state:[],knowledge_value_feedback:[],knowledge_read_policy:[]};
  Object.assign(tables,overrides);
  return {from(table) {
    let rows=[...(tables[table]||[])]; let single=false;
    const query={select(){return query;},eq(k,v){rows=rows.filter(row=>row[k]===v);return query;},is(k,v){return query.eq(k,v);},
      order(){return query;},limit(n){rows=rows.slice(0,n);return query;},maybeSingle(){single=true;return query;},
      then(resolve){return Promise.resolve({data:single?(rows[0]??null):rows,error:null}).then(resolve);}};
    return query;
  }};
}
describe('reader queries',()=>{
  it('returns only the authenticated owner’s item and current revision score',async()=>{
    const queries=createReaderQueries(database(),'a'); const result=await queries.item(own);
    expect(result.item.title).toBe('Own title'); expect(result.revision.body_text).toBe('own article'); expect(result.score.score).toBe(80); expect(result.score.current_valid).toBe(false);
    expect(await queries.item(other)).toBeNull();
  });
  it('normalizes database offset time without losing PostgreSQL microseconds',async()=>{
    const db=database({content_item:[{id:own,user_id:'a',removed_at:null,first_seen_at:'2026-09-13T08:00:00.123456+08:00'},{id:other,user_id:'a',removed_at:null,first_seen_at:'2026-09-13T08:00:00.123455+08:00'}]});
    const page=await createReaderQueries(db,'a').list({limit:1});
    expect(JSON.parse(Buffer.from(page.next_cursor,'base64url').toString()).time).toBe('2026-09-13T00:00:00.123456Z');
  });
  it('rejects absent identity and isolates collection rows without legacy read flags',async()=>{
    expect(()=>createReaderQueries(database(),null)).toThrow();
    const result=await createReaderQueries(database(),'a').list(); expect(result.items.map(item=>item.id)).toEqual([own]);
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it.each([null,[],{user:'a',version:1,scope:'collection',expires:Date.now()+60000,id:'------------------------------------',time:'2026-09-13T00:00:00Z'},
    {user:'a',version:1,scope:'collection',expires:Date.now()+60000,id:own,time:'2026-02-30T00:00:00Z'}])('classifies malformed cursor as a client error: %j',async anchor=>{
    const cursor=Buffer.from(JSON.stringify(anchor)).toString('base64url');
    await expect(createReaderQueries(database(),'a').list({cursor})).rejects.toThrow('CURSOR_EXPIRED');
  });
});

describe('coverage score reader identity',()=>{
  const revision={id:'rev-a',item_id:own,user_id:'a',body_text:'Available historical text '.repeat(30),extraction_state:'partial',format:'markdown',language:'en',domain:'unknown',source_metadata:{original_title:'Original',content_kind:'unverified'}};
  const snapshot=scoreAvailableArticleRevision(revision);
  const query=async(result=snapshot,rev=revision,user='a')=>createReaderQueries(database({knowledge_content_revision:[rev],knowledge_rule_score:[{user_id:user,revision_id:'rev-a',...COVERAGE_SCORING_IDENTITY,result_snapshot:result}]}),'a').item(own);
  it('shows available text scores without granting trusted reading eligibility',async()=>{
    const result=await query();
    expect(result.score).toMatchObject({coverage_current:true,current_valid:false,quality_basis:'available_text',score:snapshot.score});
  });
  it('rejects another owner and a different immutable body',async()=>{
    expect((await query(snapshot,revision,'b')).score).toBeNull();
    expect((await query(snapshot,{...revision,body_text:revision.body_text+' changed'})).score).toBeNull();
  });
  it.each(['score','level','quality_basis','details','title_hash','engine_hash'])('does not display tampered %s',async field=>{
    expect((await query({...snapshot,[field]:field==='score'?110:'tampered'})).score).toBeNull();
  });
  it('keeps missing body distinct from a valid zero',async()=>{
    const empty={...revision,body_text:''};
    expect((await query(scoreAvailableArticleRevision(empty),empty)).score).toMatchObject({score:null,scoring_state:'waiting_body'});
    const short={...revision,body_text:'short original'};
    expect((await query(scoreAvailableArticleRevision(short),short)).score).toMatchObject({score:0,level:'C',coverage_current:true});
  });
});

it('retains a valid v2 attestation when v3 also exists',async()=>{
 const revision={id:'rev-a',item_id:own,user_id:'a',body_text:'技术研究与证据。'.repeat(100),extraction_state:'complete',format:'markdown',language:'zh',domain:'technology',source_metadata:{original_title:'Original',content_kind:'original',article_format:'longform'}};
 const v2=scoreArticleRevision(revision),v3=scoreAvailableArticleRevision(revision);
 const db=database({knowledge_content_revision:[revision],knowledge_rule_score:[v2,v3].map(s=>({...s,user_id:'a',result_snapshot:s}))});
 expect((await createReaderQueries(db,'a').item(own)).score).toEqual({...v2,current_valid:true});
});
it('empty body with stale v2 score still awaits retrieval',async()=>{
 const db=database({knowledge_content_revision:[{id:'rev-a',item_id:own,user_id:'a',body_text:''}]});
 expect((await createReaderQueries(db,'a').item(own)).score).toMatchObject({score:null,scoring_state:'waiting_body'});
});
