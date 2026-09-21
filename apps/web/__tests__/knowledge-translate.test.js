import { readTranslationStream } from "../app/api/lib/knowledge/translation-stream.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSupabase, enqueue } = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getSupabase,
  enqueue,
  applyReadScope: (q) => q,
}));

import {
  POST,
  createTranslationBatches,
  parseNumberedTranslations,
} from "../app/api/knowledge-translate/route.js";

function makeSupabase(article) {
  const selectSingle = vi.fn().mockResolvedValue({ data: article, error: null });
  const selectEq = vi.fn(() => ({ single: selectSingle }));
  const select = vi.fn(() => ({ eq: selectEq }));

  const updateSelect = vi.fn().mockResolvedValue({ data: [{id: article.id}], error: null });
  const updateEq = vi.fn(() => ({select:updateSelect}));
  const update = vi.fn(() => ({ eq: updateEq }));

  return {
    from: vi.fn(() => ({
      select,
      update,
    })),
    updateEq,
    updateSelect,
    selectSingle,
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
    vi.stubEnv("INTEGRATION_TOKEN", "test-token");
    vi.stubEnv("OPENAI_API_KEY", "openai-test");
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
      id: "article-1",
      title: "Long English Article",
      url: "https://example.com/article",
      content: paragraphs.join("\n\n"),
      tags: ["AI"],
      channel: "reader",
      obsidian_path: "05-knowledge",
      summary: "summary",
    };
    const sb = makeSupabase(article);
    getSupabase.mockReturnValue(sb);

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
    expect(sb.updateEq).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledOnce();
  });
  async function translateFixture(payload, bytewise = false, saveError = null, zeroRows = false) {
    const article={id:'article-stream',title:'Stream test',url:'https://example.org/stream',content:'First original paragraph with enough words.\n\nSecond original paragraph with enough words.'};
    const sb=makeSupabase(article);if(saveError)sb.updateSelect.mockResolvedValue({error:saveError});if(zeroRows)sb.updateSelect.mockResolvedValue({data:[],error:null});getSupabase.mockReturnValue(sb);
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
    expect(sb.updateEq).toHaveBeenCalledOnce();
  });
  it('does not persist a provider result missing a paragraph', async()=>{
    const {sb,events}=await translateFixture(providerFrames('[0] 只有第一段'));
    expect(events.some(e=>e.error)).toBe(true);
    expect(events.some(e=>e.ok)).toBe(false);
    expect(sb.updateEq).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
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
    expect(sb.updateEq).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
  });
  it('does not enqueue or report saved when Supabase returns an error',async()=>{
    const {events}=await translateFixture(providerFrames('[0] 一段\n[1] 二段'),false,{message:'write fence denied'});
    expect(events.at(-1).error).toBe('TRANSLATION_SAVE_FAILED');expect(enqueue).not.toHaveBeenCalled();
  });
  it('reports cumulative delta characters once rather than re-counting previous text',async()=>{
    const first='[0] 一段\n',second='[1] 二段';
    const chunk=text=>`data: ${JSON.stringify({choices:[{index:0,delta:{content:text}}]})}\n\n`;
    const {events}=await translateFixture(chunk(first)+chunk(second)+'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',true);
    expect(events.filter(e=>e.progress).map(e=>e.progress)).toEqual([first.length,first.length+second.length]);
  });

  it('does not report saved or enqueue when an update affects zero rows',async()=>{
    const {events}=await translateFixture(providerFrames('[0] 一段\n[1] 二段'),false,null,true);
    expect(events.at(-1).error).toBe('TRANSLATION_SAVE_FAILED');expect(enqueue).not.toHaveBeenCalled();
  });
  it('normalizes a null JSON event to a stable translation error',async()=>{
    const {events,sb}=await translateFixture('data: null\n\ndata: [DONE]\n\n');
    expect(events.at(-1).error).toBe('TRANSLATION_INVALID_EVENT');expect(sb.updateEq).not.toHaveBeenCalled();
  });

  it('never persists the successful first batch when the second is truncated',async()=>{
    const article={id:'late-truncation',content:Array.from({length:30},(_,i)=>`Original paragraph ${i} with enough words.`).join('\n\n')};
    const sb=makeSupabase(article);getSupabase.mockReturnValue(sb);
    const mockFetch=vi.fn().mockResolvedValueOnce(sseResponse(buildNumberedTranslation(0,25)))
      .mockResolvedValueOnce(new Response(providerFrames(buildNumberedTranslation(25,5),'length')));
    vi.stubGlobal('fetch',mockFetch);
    const response=await POST(new Request('http://localhost/api/knowledge-translate',{method:'POST',headers:{authorization:'Bearer test-token','content-type':'application/json'},body:JSON.stringify({id:article.id})}));
    const events=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
    expect(mockFetch).toHaveBeenCalledTimes(2);expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');
    expect(events.some(e=>e.ok)).toBe(false);expect(sb.updateEq).not.toHaveBeenCalled();expect(enqueue).not.toHaveBeenCalled();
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
    expect(events.at(-1).error).toBe('TRANSLATION_INCOMPLETE');expect(sb.updateEq).not.toHaveBeenCalled();
  });

});
