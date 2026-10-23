import { recipeForContract } from '../app/api/lib/knowledge/translation-artifacts.js';
import { SEED_TRANSLATION_RECIPE as TRANSLATION_RECIPE, SEED_TRANSLATION_CONTRACT as TRANSLATION_CONTRACT, seedTranslationPromptHash as translationPromptHash } from './helpers/seed-contracts.js';
import { readTranslationStream } from "../app/api/lib/knowledge/translation-stream.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getServiceSupabase, enqueue, resolveAuthorizedUser } = vi.hoisted(() => ({
  getServiceSupabase: vi.fn(),
  enqueue: vi.fn(),
  resolveAuthorizedUser: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase,
  enqueue,
  applyReadScope: (q) => q,
}));

vi.mock("../app/api/lib/auth/resolve-user.js", () => ({ resolveAuthorizedUser }));
// The route's access gate (the `translate` grant) is covered by owner-route-feature-gates.test.js and
// knowledge-translation-auth.test.js; here only the test user holds it, without a has_feature RPC.
vi.mock("../app/api/lib/auth/feature-flag.js", async (importOriginal) => ({
  ...(await importOriginal()),
  featureGranted: vi.fn(async (feature, userId) => feature === "translate" && userId === "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
}));

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

import {
  POST,
  createTranslationBatches,
  parseNumberedTranslations,
} from "../app/api/knowledge-translate/route.js";

function makeSupabase(article) {
  const source = { ok: true, item_id: ID, revision_id: ID, body_hash: 'a'.repeat(64), capture_epoch: 1, body: article.content, artifacts: [] };
  const publish = vi.fn(async params => ({ data: { ok: true, artifact: { id: ID, item_id: ID, capture_epoch:1, revision_id: ID, body_hash: source.body_hash, bilingual_body: params.p_body, target_language: 'zh', provider: "openai", model: "gpt-4o-mini", prompt_hash: translationPromptHash("zh"), recipe_version: TRANSLATION_RECIPE } } }));
  return {
    from: vi.fn(() => { throw new Error('Legacy table access forbidden'); }),
    rpc: vi.fn((name, params) => name === 'knowledge_translation_preflight' ? Promise.resolve({ data: source }) : publish(params)),
    publish, source,
  };
}

function sseResponse(text) {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function buildNumberedTranslation(start, count) {
  return Array.from({ length: count }, (_, i) => `[${i}] 翻译段落 ${start + i + 1}`).join("\n\n");
}

describe("knowledge translate", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("OWNER_USER_ID", USER);
    resolveAuthorizedUser.mockResolvedValue({ userId: USER });
    vi.stubEnv("INTEGRATION_TOKEN", "test-token");
    vi.stubEnv("OPENAI_API_KEY", "openai-test");
  });

  const request = (id = ID, extra = {}) => new Request('http://localhost/api/knowledge-translate', { method: 'POST', body: JSON.stringify({ id, ...extra }) });
  it.each([null, 'not-a-uuid'])('rejects invalid id %s before database or provider', async id => {
    vi.stubGlobal('fetch', vi.fn());
    expect((await POST(request(id))).status).toBe(400);
    expect(getServiceSupabase).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it.each([null, 'invalid'])('rejects unresolved or invalid principal %s', async userId => {
    resolveAuthorizedUser.mockResolvedValue({ userId });
    expect((await POST(request())).status).toBe(401);
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('fails closed on missing schema before any paid call', async () => {
    const sb = makeSupabase({content:'Original paragraph'});
    sb.rpc.mockResolvedValue({error:{code:'PGRST202'}}); getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn());
    expect((await POST(request())).status).toBe(503); expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['CANONICAL_IMPORT_REQUIRED','TRANSLATION_SOURCE_CONFLICT','TRANSLATION_NOT_FOUND'])('rejects preflight %s before any paid call', async code => {
    const sb = makeSupabase({content:'Original paragraph'});
    sb.rpc.mockResolvedValue({data:{ok:false,code}}); getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn());
    const res = await POST(request()); expect(res.status).toBe(code === 'TRANSLATION_NOT_FOUND' ? 404 : 409);
    expect((await res.json()).error).toBe(code); expect(fetch).not.toHaveBeenCalled();
  });
  it('reuses matching artifact, revalidates pinned source, ignores browser user', async () => {
    const sb = makeSupabase({content:'Original paragraph'});
    const artifact = {id:ID, item_id:ID, capture_epoch:1, revision_id:ID, body_hash:'a'.repeat(64), target_language:'zh', provider:"openai",model:"gpt-4o-mini",prompt_hash:translationPromptHash("zh"),recipe_version:TRANSLATION_RECIPE, bilingual_body:'Stored bilingual'};
    sb.source.artifacts=[artifact]; sb.publish.mockResolvedValue({data:{ok:true,artifact}}); getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn());
    const result = await (await POST(request(ID,{userId:'attacker'}))).text();
    expect(result).toContain('Stored bilingual'); expect(fetch).not.toHaveBeenCalled();
    expect(sb.rpc).toHaveBeenCalledWith('knowledge_translation_preflight',{p_user:USER,p_saved_id:ID,p_recipe:TRANSLATION_RECIPE});
    expect(sb.publish).toHaveBeenCalledWith(expect.objectContaining({p_user:USER,p_revision_id:ID,p_body_hash:'a'.repeat(64),p_capture_epoch:1}));
  });
  it.each(['not json', 'null', JSON.stringify({id:ID,padding:'x'.repeat(4096)})])('bounds and validates the request body', async body => {
    vi.stubGlobal('fetch',vi.fn());
    const response=await POST(new Request('http://localhost/api/knowledge-translate',{method:'POST',body}));
    expect([400,413]).toContain(response.status);expect(getServiceSupabase).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['x'.repeat(262145),Array.from({length:501},()=> 'A complete paragraph.').join('\n\n')])('bounds source work before provider fetch',async content=>{
    getServiceSupabase.mockReturnValue(makeSupabase({content}));vi.stubGlobal('fetch',vi.fn());
    expect((await POST(request())).status).toBe(413);expect(fetch).not.toHaveBeenCalled();
  });
  it('never reports a different source returned by publish as saved',async()=>{
    const sb=makeSupabase({content:'Original paragraph'});
    sb.source.artifacts=[{id:ID,item_id:ID,body_hash:'a'.repeat(64),revision_id:ID,target_language:'zh',provider:"openai",model:"gpt-4o-mini",prompt_hash:translationPromptHash("zh"),recipe_version:TRANSLATION_RECIPE,bilingual_body:'Cached'}];
    sb.publish.mockResolvedValue({data:{ok:true,artifact:{id:ID,revision_id:USER,body_hash:'a'.repeat(64),bilingual_body:'Wrong revision'}}});
    getServiceSupabase.mockReturnValue(sb);vi.stubGlobal('fetch',vi.fn());
    const response=await (await POST(request())).text();expect(response).toContain('TRANSLATION_SAVE_FAILED');expect(fetch).not.toHaveBeenCalled();
  });
  it("splits long translations into multiple 25-paragraph batches", () => {
    const blocks = Array.from({ length: 53 }, (_, idx) => ({ idx, text: `Paragraph ${idx + 1}` }));
    const batches = createTranslationBatches(blocks, 25);

    expect(batches).toHaveLength(3);
    expect(batches[0].batch).toHaveLength(25);
    expect(batches[1].batch).toHaveLength(25);
    expect(batches[2].batch).toHaveLength(3);
    expect(batches[2].numbered).toContain("[2] Paragraph 53");
  });

  it("parses numbered translation output reliably", () => {
    const parsed = parseNumberedTranslations("[0] 第一段\n\n[1] 第二段\n\n[2] 第三段", 3);
    expect(parsed).toEqual(["第一段", "第二段", "第三段"]);
  });

  it("translates every paragraph of a long article instead of truncating after 25", async () => {
    const paragraphs = Array.from({ length: 30 }, (_, idx) => `Paragraph ${idx + 1} original text with enough words.`);
    const article = {
      id: ID,
      title: "Long English Article",
      url: "https://example.com/article",
      content: paragraphs.join("\n\n"),
      tags: ["AI"],
      channel: "reader",
      obsidian_path: "05-knowledge",
      summary: "summary",
    };
    const sb = makeSupabase(article);
    getServiceSupabase.mockReturnValue(sb);

    const mockFetch = vi.fn()
      .mockResolvedValueOnce(sseResponse(buildNumberedTranslation(0, 25)))
      .mockResolvedValueOnce(sseResponse(buildNumberedTranslation(25, 5)));
    vi.stubGlobal("fetch", mockFetch);

    const request = new Request("http://localhost/api/knowledge-translate", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: article.id }),
    });

    const response = await POST(request);
    const body = await response.text();
    const dataLines = body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice(6))
      .filter((line) => line !== "[DONE]")
      .map((line) => JSON.parse(line));
    const finalEvent = dataLines.find((event) => event.ok);

    expect(dataLines.filter(event=>event.progress).at(-1).progress).toBe(buildNumberedTranslation(0,25).length + buildNumberedTranslation(25,5).length);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(finalEvent.ok).toBe(true);
    expect(finalEvent.content).toContain("Paragraph 1 original text");
    expect(finalEvent.content).toContain("翻译段落 1");
    expect(finalEvent.content).toContain("Paragraph 30 original text");
    expect(finalEvent.content).toContain("翻译段落 30");
    expect(finalEvent.content).not.toContain("仅翻译了前 25 段");
    expect(sb.publish).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
    expect(sb.from).not.toHaveBeenCalled();
  });
  async function translateFixture(payload, bytewise = false, saveError = null, zeroRows = false) {
    const article={id:ID,title:'Stream test',url:'https://example.org/stream',content:'First original paragraph with enough words.\n\nSecond original paragraph with enough words.'};
    const sb=makeSupabase(article);if(saveError)sb.publish.mockResolvedValue({data:{ok:false,code:'TRANSLATION_SOURCE_CONFLICT'}});if(zeroRows)sb.publish.mockResolvedValue({data:null,error:null});getServiceSupabase.mockReturnValue(sb);
    const bytes=new TextEncoder().encode(payload);
    const stream=new ReadableStream({start(controller){
      if(bytewise) for(const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      else controller.enqueue(bytes);
      controller.close();
    }});
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(stream,{headers:{'Content-Type':'text/event-stream'}})));
    const response=await POST(new Request('http://localhost/api/knowledge-translate',{method:'POST',headers:{authorization:'Bearer test-token','content-type':'application/json'},body:JSON.stringify({id:article.id})}));
    const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
    return {sb,events};
  }
  function providerFrames(text,reason='stop',done=true) {
    return `data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})}\r\n\r\ndata: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:reason}]})}\r\n\r\n${done?'data: [DONE]\r\n\r\n':''}`;
  }
  it('preserves JSON and Chinese characters across every byte boundary', async()=>{
    const {sb,events}=await translateFixture(providerFrames('[0] 第一段完整译文\n\n[1] 第二段完整译文'),true);
    expect(events.find(e=>e.ok)?.content).toContain('第一段完整译文');
    expect(events.find(e=>e.ok)?.content).toContain('第二段完整译文');
    expect(sb.publish).toHaveBeenCalledOnce();
  });
  it('does not persist a provider result missing a paragraph', async()=>{
    const {sb,events}=await translateFixture(providerFrames('[0] 只有第一段'));
    expect(events.some(e=>e.error)).toBe(true);
    expect(events.some(e=>e.ok)).toBe(false);
    expect(sb.publish).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['EOF without terminal marker',()=>providerFrames('[0] 一段\n[1] 二段','stop',false)],
    ['token limit',()=>providerFrames('[0] 一段\n[1] 二段','length')],
    ['content filter',()=>providerFrames('[0] 一段\n[1] 二段','content_filter')],
    ['duplicate numbering',()=>providerFrames('[0] 一段\n[0] 第二段')],
    ['out of range numbering',()=>providerFrames('[0] 一段\n[2] 第二段')],
    ['empty paragraph',()=>providerFrames('[0] 一段\n[1] ')],
    ['malformed JSON',()=> 'data: {broken}\n\ndata: [DONE]\n\n'],
    ['no stop reason',()=> 'data: {"choices":[{"delta":{"content":"[0] 一段\\n[1] 二段"}}]}\n\ndata: [DONE]\n\n'],
  ])('does not persist %s',async(_name,payload)=>{
    const {sb,events}=await translateFixture(payload());
    expect(events.some(e=>e.error)).toBe(true);expect(events.some(e=>e.ok)).toBe(false);
    expect(sb.publish).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
  });
  it('reports a source publish conflict without claiming success',async()=>{
    const {events}=await translateFixture(providerFrames('[0] 一段\n[1] 二段'),false,{message:'write fence denied'});
    expect(events.at(-1).error).toBe('TRANSLATION_SOURCE_CONFLICT');expect(enqueue).not.toHaveBeenCalled();
  });
  it('reports cumulative delta characters once rather than re-counting previous text',async()=>{
    const first='[0] 一段\n',second='[1] 二段';
    const chunk=text=>`data: ${JSON.stringify({choices:[{index:0,delta:{content:text}}]})}\n\n`;
    const {events}=await translateFixture(chunk(first)+chunk(second)+'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',true);
    expect(events.filter(e=>e.progress).map(e=>e.progress)).toEqual([first.length,first.length+second.length]);
  });

  it('does not report saved when publish returns no artifact',async()=>{
    const {events}=await translateFixture(providerFrames('[0] 一段\n[1] 二段'),false,null,true);
    expect(events.at(-1).error).toBe('TRANSLATION_SAVE_FAILED');expect(enqueue).not.toHaveBeenCalled();
  });
  it('normalizes a null JSON event to a stable translation error',async()=>{
    const {events,sb}=await translateFixture('data: null\n\ndata: [DONE]\n\n');
    expect(events.at(-1).error).toBe('TRANSLATION_INVALID_EVENT');expect(sb.publish).not.toHaveBeenCalled();
  });

  it('never persists the successful first batch when the second is truncated',async()=>{
    const article={id:ID,content:Array.from({length:30},(_,i)=>`Original paragraph ${i} with enough words.`).join('\n\n')};
    const sb=makeSupabase(article);getServiceSupabase.mockReturnValue(sb);
    const mockFetch=vi.fn().mockResolvedValueOnce(sseResponse(buildNumberedTranslation(0,25)))
      .mockResolvedValueOnce(new Response(providerFrames(buildNumberedTranslation(25,5),'length')));
    vi.stubGlobal('fetch',mockFetch);
    const response=await POST(new Request('http://localhost/api/knowledge-translate',{method:'POST',headers:{authorization:'Bearer test-token','content-type':'application/json'},body:JSON.stringify({id:article.id})}));
    const events=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
    expect(mockFetch).toHaveBeenCalledTimes(2);expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');
    expect(events.some(e=>e.ok)).toBe(false);expect(sb.publish).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
  });
  it('accepts multiline data, comments and usage frames',async()=>{
    const payload=': heartbeat\n\nevent: message\ndata: {"choices":\ndata: [{"index":0,"delta":{"content":"译文"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":4}}\n\ndata:[DONE]\n\n';
    expect(await readTranslationStream(new Response(payload).body)).toBe('译文');
  });
  it('rejects content after the stop frame',async()=>{
    const payload=providerFrames('[0] 一段','stop',false)+'data: {"choices":[{"delta":{"content":"late"}}]}\n\ndata: [DONE]\n\n';
    await expect(readTranslationStream(new Response(payload).body)).rejects.toThrow('TRANSLATION_INVALID_EVENT');
  });
  it('normalizes a truncated UTF-8 sequence at EOF',async()=>{
    await expect(readTranslationStream(new Response(new Uint8Array([0xe4])).body)).rejects.toThrow('TRANSLATION_INVALID_EVENT');
  });
  it('bounds generated translation characters',async()=>{
    await expect(readTranslationStream(new Response(providerFrames('x'.repeat(2_000_001))).body)).rejects.toThrow('TRANSLATION_TOO_LARGE');
  });
  it('bounds received bytes including non-content frames',async()=>{
    await expect(readTranslationStream(new Response(':'+ 'x'.repeat(8_000_001)).body)).rejects.toThrow('TRANSLATION_TOO_LARGE');
  });
  it('fails closed on a marker-shaped line inside a translated paragraph',async()=>{
    const {events,sb}=await translateFixture(providerFrames('[0] 一段\n[3] 引用\n[1] 二段'));
    expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');expect(sb.publish).not.toHaveBeenCalled();
  });

});

describe('bounded contract regressions',()=>{
  beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('OWNER_USER_ID',USER);vi.stubEnv('OPENAI_API_KEY','synthetic');resolveAuthorizedUser.mockResolvedValue({userId:USER});});
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  const req=signal=>new Request('http://localhost/api/knowledge-translate',{method:'POST',body:JSON.stringify({id:ID}),signal});
  it.each(['# Heading','```js\nconsole.log(1)\n```','tiny',''])('rejects no eligible prose with 422: %s',async content=>{
    const sb=makeSupabase({content});getServiceSupabase.mockReturnValue(sb);vi.stubGlobal('fetch',vi.fn());
    const response=await POST(req());expect(response.status).toBe(422);expect((await response.json()).error).toBe('NOTHING_TO_TRANSLATE');
    expect(sb.publish).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
  });
  it('fingerprints both prompts, model, provider, parameters, batch size and assembly',()=>{
    expect(TRANSLATION_RECIPE).toMatch(/^bilingual-v1:[a-f0-9]{64}$/);
    for(const key of ['rules','provider','model','batchSize','parameters','prompts']) {
      expect(recipeForContract({...TRANSLATION_CONTRACT,[key]:'changed'})).not.toBe(TRANSLATION_RECIPE);
    }
    for(const target of ['en','zh']) expect(recipeForContract({...TRANSLATION_CONTRACT,prompts:{...TRANSLATION_CONTRACT.prompts,[target]:'changed'}})).not.toBe(TRANSLATION_RECIPE);
  });
  it('reuses older epoch artifact with a fresh epoch capability',async()=>{
    const sb=makeSupabase({content:'Original paragraph'});sb.source.capture_epoch=7;
    const artifact=(await sb.publish({p_body:'Stored first body'})).data.artifact;
    sb.publish.mockClear();sb.source.artifacts=[artifact];getServiceSupabase.mockReturnValue(sb);vi.stubGlobal('fetch',vi.fn());
    const body=await (await POST(req())).text();expect(body).toContain('Stored first body');expect(fetch).not.toHaveBeenCalled();
    expect(sb.publish).toHaveBeenCalledWith(expect.objectContaining({p_capture_epoch:7}));
  });
  it.each(['recipe_version','provider','model','prompt_hash','body_hash','target_language'])('does not reuse mismatched %s',async field=>{
    const sb=makeSupabase({content:'Original paragraph'});const artifact=(await sb.publish({p_body:'Old body'})).data.artifact;
    artifact[field]='wrong';sb.source.artifacts=[artifact];getServiceSupabase.mockReturnValue(sb);vi.stubGlobal('fetch',vi.fn(async()=>sseResponse('[0] Fresh translation')));
    const body=await (await POST(req())).text();expect(fetch).toHaveBeenCalledOnce();expect(body).toContain('Fresh translation');
  });
  it('counts UTF8 and original overhead before buying remaining batches',async()=>{
    const sb=makeSupabase({content:Array.from({length:30},()=> 'Original paragraph').join('\n\n')});getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn(async()=>sseResponse(Array.from({length:25},(_,i)=>`[${i}] ${'译'.repeat(14000)}`).join('\n'))));
    const body=await (await POST(req())).text();expect(body).toContain('TRANSLATION_TOO_LARGE');expect(fetch).toHaveBeenCalledOnce();expect(sb.publish).not.toHaveBeenCalled();
  });
  it('publishes fully validated paid output even if cancellation arrives at completion',async()=>{
    const abort=new AbortController();const sb=makeSupabase({content:'Original paragraph'});getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn(async()=>{const response=sseResponse('[0] Complete translation');abort.abort();return response;}));
    expect(await (await POST(req(abort.signal))).text()).toContain('"ok":true');expect(sb.publish).toHaveBeenCalledOnce();
  });
  it('never publishes an aborted incomplete provider stream',async()=>{
    const sb=makeSupabase({content:'Original paragraph'});getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({start(c){c.error(new Error('aborted'));}}))));
    expect(await (await POST(req())).text()).not.toContain('"ok":true');expect(sb.publish).not.toHaveBeenCalled();
  });
});

describe("translate snapshot and usage (PA configurable LLM, L2)", () => {
  afterEach(async () => {
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    const { __setConfigLoaderForTests } = await import('../app/api/lib/llm/config.js');
    const { SEED } = await import('../app/api/lib/llm/seed.js');
    const { __setUsageSinkForTests } = await import('../app/api/lib/llm/usage.js');
    __setConfigLoaderForTests(async () => ({ version: 1, config: structuredClone(SEED) }));
    __setUsageSinkForTests(async () => {}, () => {});
  });
  beforeEach(() => {
    vi.clearAllMocks(); vi.stubEnv("OWNER_USER_ID", USER); resolveAuthorizedUser.mockResolvedValue({ userId: USER });
    vi.stubEnv("OPENAI_API_KEY", "openai-test"); vi.stubEnv("DEEPSEEK_API_KEY", "ds-test");
  });
  const longArticle = n => ({ content: Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} original text with enough words.`).join("\n\n") });
  const post = () => POST(new Request("http://localhost/api/knowledge-translate", { method: "POST", body: JSON.stringify({ id: ID }) }));

  it("keeps one snapshot across batches when the configuration changes mid-request", async () => {
    const { __setConfigLoaderForTests, invalidateConfigCache } = await import('../app/api/lib/llm/config.js');
    const { SEED } = await import('../app/api/lib/llm/seed.js');
    const sb = makeSupabase(longArticle(30)); getServiceSupabase.mockReturnValue(sb);
    const other = structuredClone(SEED);
    other.models['deepseek:deepseek-chat'] = { ...other.models['openai:gpt-4o-mini'], provider: 'deepseek', name: 'deepseek-chat' };
    other.tasks.translate.models = ['deepseek:deepseek-chat'];
    const mockFetch = vi.fn()
      .mockImplementationOnce(async () => { __setConfigLoaderForTests(async () => ({ version: 2, config: other })); invalidateConfigCache(); return sseResponse(buildNumberedTranslation(0, 25)); })
      .mockImplementationOnce(async () => sseResponse(buildNumberedTranslation(25, 5)));
    vi.stubGlobal("fetch", mockFetch);
    await (await post()).text();
    expect(mockFetch.mock.calls.map(c => c[0])).toEqual(['https://api.openai.com/v1/chat/completions', 'https://api.openai.com/v1/chat/completions']);
    expect(sb.rpc).toHaveBeenCalledWith('knowledge_translation_preflight', { p_user: USER, p_saved_id: ID, p_recipe: TRANSLATION_RECIPE });
    expect(sb.publish).toHaveBeenCalledWith(expect.objectContaining({ p_recipe: TRANSLATION_RECIPE, p_model: 'gpt-4o-mini' }));
  });
  it("without a key: 503 when there is nothing cached, reuse when a matching artifact exists", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const sb = makeSupabase({ content: 'Original paragraph' }); getServiceSupabase.mockReturnValue(sb); vi.stubGlobal('fetch', vi.fn());
    const res = await post(); expect(res.status).toBe(503); expect((await res.json()).error).toBe('LLM_NOT_CONFIGURED');
    const artifact = { id: ID, item_id: ID, capture_epoch: 1, revision_id: ID, body_hash: 'a'.repeat(64), target_language: 'zh', provider: 'openai', model: 'gpt-4o-mini', prompt_hash: translationPromptHash('zh'), recipe_version: TRANSLATION_RECIPE, bilingual_body: 'Stored bilingual' };
    const sb2 = makeSupabase({ content: 'Original paragraph' }); sb2.source.artifacts = [artifact]; sb2.publish.mockResolvedValue({ data: { ok: true, artifact } }); getServiceSupabase.mockReturnValue(sb2);
    expect(await (await post()).text()).toContain('Stored bilingual'); expect(fetch).not.toHaveBeenCalled();
  });
  it("records a batch with incomplete paragraph numbering as invalid_output, never success", async () => {
    const { __setUsageSinkForTests } = await import('../app/api/lib/llm/usage.js');
    const rows = []; const queued = [];
    __setUsageSinkForTests(async r => { rows.push(...r); }, fn => queued.push(fn));
    getServiceSupabase.mockReturnValue(makeSupabase(longArticle(3)));
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse("[0] 只有一段")));
    await (await post()).text();
    for (const f of queued) await f();
    expect(rows.map(r => [r.ok, r.error_class])).toEqual([[false, 'invalid_output']]);
  });
});

describe('stream usage settlement in the route (TokenHub learnings design §5.3–5.4)', () => {
  const USAGE = `data: ${JSON.stringify({ model: 'gpt-4o-mini-2024-07-18', choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } })}\n\n`;
  const payloadWithUsage = text => `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n${USAGE}data: [DONE]\n\n`;
  let gate, restoreGate;
  beforeEach(async () => {
    vi.clearAllMocks(); vi.stubEnv('OWNER_USER_ID', USER); resolveAuthorizedUser.mockResolvedValue({ userId: USER });
    vi.stubEnv('INTEGRATION_TOKEN', 'test-token'); vi.stubEnv('OPENAI_API_KEY', 'openai-test');
    const { __setSpendGateForTests } = await import('../app/api/lib/llm/admission.js');
    const { recordingSpendGate } = await import('./setup/spend-double.js');
    gate = recordingSpendGate(); __setSpendGateForTests(gate); restoreGate = () => __setSpendGateForTests(null);
    const { __setConfigLoaderForTests, invalidateConfigCache } = await import('../app/api/lib/llm/config.js');
    const { SEED } = await import('../app/api/lib/llm/seed.js');
    const c = structuredClone(SEED); c.models['openai:gpt-4o-mini'].price = { version: 2, input: 1_000_000, output: 2_000_000 };
    __setConfigLoaderForTests(async () => ({ version: 1, config: c })); invalidateConfigCache();
  });
  afterEach(async () => { restoreGate(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); const { __setConfigLoaderForTests, invalidateConfigCache } = await import('../app/api/lib/llm/config.js'); __setConfigLoaderForTests(null); invalidateConfigCache(); });
  const run = async payload => {
    const article = { id: ID, title: 'Usage', url: 'https://example.org/u', content: 'First original paragraph with enough words.\n\nSecond original paragraph with enough words.' };
    const sb = makeSupabase(article); getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(payload)); c.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } })));
    const response = await POST(new Request('http://localhost/api/knowledge-translate', { method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify({ id: article.id }) }));
    const events = (await response.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    return { sb, events };
  };
  it('the request body asks for usage and a complete stream settles the reservation exactly once', async () => {
    const { events } = await run(payloadWithUsage('[0] 一段\n[1] 二段'));
    expect(events.at(-1).ok).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0][1].body).stream_options).toEqual({ include_usage: true });
    expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(1);
    expect(gate.calls.find(c => c[0] === 'settle')[2]).toBe(12 * 1 + 7 * 2);   // micro-yuan at the configured prices
  });
  it('a stream that completed but failed paragraph numbering still settles (the provider billed it)', async () => {
    const { events } = await run(payloadWithUsage('[0] 只有一段'));
    expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');
    expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(1);
  });
  it('a stream cut before [DONE] keeps the reservation (no settle, no release)', async () => {
    const { events } = await run(`data: ${JSON.stringify({ choices: [{ delta: { content: '[0] 一段\n[1] 二段' }, finish_reason: 'stop' }] })}\n\n${USAGE}`);
    expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');
    expect(gate.calls.filter(c => c[0] === 'settle' || c[0] === 'release')).toHaveLength(0);
  });
  it('the SSE stream closes only after a slow settlement finished (finish is awaited)', async () => {
    const { __setSpendGateForTests } = await import('../app/api/lib/llm/admission.js');
    let settled = false;
    __setSpendGateForTests({ reserve: async () => ({ reservationId: 'r', remaining: 1, db: 'db' }), settle: async () => { await new Promise(r => setTimeout(r, 60)); settled = true; }, release: async () => {} });
    const { events } = await run(payloadWithUsage('[0] 一段\n[1] 二段'));
    expect(events.at(-1).ok).toBe(true); expect(settled).toBe(true);
  });
  it('a settlement slower than the wait is handed to keepAlive BEFORE the SSE closes, while it is still pending (design §5.4)', async () => {
    const { __setSpendGateForTests, __setSpendKeepAliveForTests, SETTLEMENT_WAIT_MS } = await import('../app/api/lib/llm/admission.js');
    const order = [];
    __setSpendKeepAliveForTests(p => { order.push('keepAlive'); void p; });
    __setSpendGateForTests({ reserve: async () => ({ reservationId: 'r', remaining: 1, db: 'db' }),
      settle: async () => { await new Promise(r => setTimeout(r, SETTLEMENT_WAIT_MS + 300)); order.push('settled'); }, release: async () => {} });
    try {
      const { events } = await run(payloadWithUsage('[0] 一段\n[1] 二段'));
      order.push('closed');
      expect(events.at(-1).ok).toBe(true);
      expect(order).toEqual(['keepAlive', 'closed']);   // settle had not completed when the stream closed...
      await new Promise(r => setTimeout(r, 500));
      expect(order).toEqual(['keepAlive', 'closed', 'settled']);   // ...and it still finishes afterwards
    } finally { __setSpendKeepAliveForTests(null); }
  }, 15000);
  it('a transport failure carrying arbitrary text reaches the browser only as a fixed code', async () => {
    const article = { id: ID, title: 'Leak', url: 'https://example.org/l', content: 'First original paragraph with enough words.' };
    const sb = makeSupabase(article); getServiceSupabase.mockReturnValue(sb);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({ pull() { throw new Error('reset by peer sk-live-topsecret'); } }), { headers: { 'Content-Type': 'text/event-stream' } })));
    const response = await POST(new Request('http://localhost/api/knowledge-translate', { method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify({ id: article.id }) }));
    const text = await response.text();
    expect(text).not.toContain('topsecret'); expect(text).toContain('"error":"TRANSLATION_STREAM_FAILED"');
  });
});
