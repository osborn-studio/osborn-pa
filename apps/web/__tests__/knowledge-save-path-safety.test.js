import {afterEach,beforeEach,expect,it,vi} from 'vitest';
vi.mock('../app/api/lib/knowledge/extract.js',()=>({isInternalUrl:()=>false,extractContent:vi.fn()}));
vi.mock('../app/api/lib/knowledge/classify.js',()=>({generateTitle:async()=> 'Same title',classifyContent:vi.fn()}));
vi.mock('../app/api/lib/knowledge/legacy-vault-client.js',()=>({tryDirectVaultWrite:vi.fn(async()=>({written:false,outcome:'not_attempted'}))}));
import {saveKnowledge} from '../app/api/lib/services/knowledge-save.js';
import {tryDirectVaultWrite} from '../app/api/lib/knowledge/legacy-vault-client.js';
const existing={id:'11111111-1111-4111-8111-111111111111',url:'https://example.com/old',obsidian_path:'05-knowledge/original.md'};
let repo,deps;
beforeEach(()=>{
 vi.clearAllMocks();let sequence=0;
 repo={getByUrl:vi.fn(async url=>url===existing.url?existing:null),create:vi.fn(async row=>({...row,id:`new-${++sequence}`,obsidian_path:row.obsidianPath})),replaceOwned:vi.fn(async(id,row)=>({...row,id,obsidian_path:row.obsidianPath})),enqueue:vi.fn(async()=>({id:'queue'}))};
 deps={repo,extractContent:vi.fn(async()=>({title:'Same title',content:'Synthetic article',source_type:'webpage'})),classifyContent:vi.fn(async()=>({folder:'00-inbox',tags:[],one_line_summary:'Synthetic'}))};
});
afterEach(()=>vi.useRealTimers());
const url=(content,strategy='auto')=>({type:'url',content,strategy,channel:'web'});
it('keeps an overwritten record at its existing canonical path and leaves dependencies unchanged',async()=>{
 const result=await saveKnowledge(url(existing.url,'overwrite'),Object.freeze(deps));
 expect(result.result.status).toBe('queued');
 expect(repo.replaceOwned).toHaveBeenCalledWith(existing.id,expect.objectContaining({obsidianPath:existing.obsidian_path}));
 expect(tryDirectVaultWrite.mock.calls[0][0]).toBe(existing.obsidian_path);
 expect(repo.enqueue).toHaveBeenCalledWith(expect.objectContaining({folder:'05-knowledge',filename:'original.md'}));
});
it('does not overwrite an earlier record when the same dependencies are reused',async()=>{
 await saveKnowledge(url(existing.url,'overwrite'),deps);
 await saveKnowledge(url('https://example.com/new'),deps);
 expect(repo.replaceOwned).toHaveBeenCalledTimes(1);expect(repo.create).toHaveBeenCalledTimes(1);
 expect(deps).not.toHaveProperty('__overwriteExistingId');
});
it('does not retain an overwrite target after extraction fails',async()=>{
 deps.extractContent.mockRejectedValueOnce(new Error('synthetic extraction failure'));
 await expect(saveKnowledge(url(existing.url,'overwrite'),deps)).rejects.toThrow('synthetic extraction failure');
 await saveKnowledge(url('https://example.com/new'),deps);
 expect(repo.replaceOwned).not.toHaveBeenCalled();expect(repo.create).toHaveBeenCalledTimes(1);
});
it('assigns different paths to same-title captures on the same day',async()=>{
 await saveKnowledge({type:'text',content:'Synthetic one',channel:'web'},deps);
 await saveKnowledge({type:'text',content:'Synthetic two',channel:'web'},deps);
 const paths=repo.create.mock.calls.map(([row])=>row.obsidianPath);
 expect(new Set(paths).size).toBe(2);
 for(let i=0;i<2;i++)expect(tryDirectVaultWrite.mock.calls[i][0]).toBe(paths[i]);
});
it('keeps classifier traversal out of canonical and queue paths',async()=>{
 deps.classifyContent.mockResolvedValue({folder:'../outside',tags:[],one_line_summary:'Synthetic'});
 await saveKnowledge(url('https://example.com/new'),deps);
 expect(repo.create.mock.calls[0][0].obsidianPath).toMatch(/^00-inbox\//);
 expect(repo.enqueue.mock.calls[0][0].folder).toBe('00-inbox');
});
it('bounds Unicode filenames by bytes while keeping separate capture identity',async()=>{
 deps.extractContent.mockResolvedValue({title:'合成'.repeat(100),content:'Synthetic',source_type:'webpage'});
 await saveKnowledge(url('https://example.com/unicode'),deps);
 const filename=repo.enqueue.mock.calls[0][0].filename;
 expect(Buffer.byteLength(filename,'utf8')).toBeLessThan(256);
 expect(filename).not.toContain('\ufffd');
});
it('refuses an unsafe existing path before changing canonical storage or sending a write',async()=>{
 repo.getByUrl.mockResolvedValue({...existing,obsidian_path:'../private.md'});
 expect(await saveKnowledge(url(existing.url,'overwrite'),deps)).toMatchObject({statusCode:409});
 expect(deps.extractContent).not.toHaveBeenCalled();expect(deps.classifyContent).not.toHaveBeenCalled();
 expect(repo.replaceOwned).not.toHaveBeenCalled();expect(tryDirectVaultWrite).not.toHaveBeenCalled();expect(repo.enqueue).not.toHaveBeenCalled();
});

it.each(['.obsidian','x'.repeat(300),'03-projects/../../elsewhere'])('rejects unsafe classifier folder on text capture (%s)',async folder=>{
 deps.classifyContent.mockResolvedValue({folder,tags:[],one_line_summary:'Synthetic'});
 await saveKnowledge({type:'text',content:'Synthetic text',channel:'web'},deps);
 expect(repo.enqueue.mock.calls[0][0].folder).toBe('00-inbox');
});
it.each(['',null])('assigns a new safe path for legacy missing path %j',async obsidian_path=>{
 repo.getByUrl.mockResolvedValue({...existing,obsidian_path});
 await saveKnowledge(url(existing.url,'overwrite'),deps);
 expect(repo.replaceOwned.mock.calls[0][1].obsidianPath).toMatch(/^00-inbox\/Same-title-/);
});
it('isolates concurrent overwrite and new capture with shared dependencies',async()=>{
 await Promise.all([saveKnowledge(url(existing.url,'overwrite'),deps),saveKnowledge(url('https://example.com/new'),deps)]);
 expect(repo.replaceOwned).toHaveBeenCalledTimes(1);expect(repo.create).toHaveBeenCalledTimes(1);
});
