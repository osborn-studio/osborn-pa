import { it, expect, vi, afterEach } from 'vitest';
import { saveKnowledge } from '../app/api/lib/services/knowledge-save.js';
afterEach(()=>vi.unstubAllGlobals());
it('overwrite persists new content on the existing owned saved row before canonical capture',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:false})));
 const prior={id:'saved-existing',url:'https://example.org/bridge',title:'Old'};
 const repo={getByUrl:vi.fn(async()=>prior),create:vi.fn(),replaceOwned:vi.fn(async(id,input)=>({...prior,title:input.title})),enqueue:vi.fn(async()=>({id:'queue'}))};
 const persistCanonical=vi.fn(async()=>({canonicalId:'same-canonical',versionId:'new-version',contentItemId:'ci',bridgeState:'ready'}));
 const result=await saveKnowledge({type:'url',content:prior.url,channel:'web',strategy:'overwrite'},{repo,userId:'owner',persistCanonical,extractContent:async()=>({title:'Renamed',content:'New source text',source_type:'webpage'}),classifyContent:async()=>({folder:'05-knowledge',tags:[],one_line_summary:'A separate summary'})});
 expect(repo.replaceOwned).toHaveBeenCalledWith(prior.id,expect.objectContaining({content:'New source text',title:'Renamed'}));
 expect(repo.create).not.toHaveBeenCalled();
 expect(persistCanonical).toHaveBeenCalledWith(expect.objectContaining({savedUrlId:prior.id,content:'New source text'}));
 expect(result.result.status).toBe('queued');expect(result.result.canonical.id).toBe(prior.id);expect(result.result.canonical.canonical_id).toBe('same-canonical');expect(result.result.canonical.version_id).toBe('new-version');
});
