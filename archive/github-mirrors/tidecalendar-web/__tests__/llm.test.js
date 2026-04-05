// __tests__/llm.test.js — LLM 工具函数测试
import { describe, it, expect } from "vitest";
import { extractJSON, isRefusal } from "../app/api/lib/llm";

describe("extractJSON", () => {
  it("解析纯 JSON", () => {
    const r = extractJSON('{"type":"schedule","data":{}}');
    expect(r).toEqual({ type: "schedule", data: {} });
  });

  it("提取 ```json 块", () => {
    const raw = '这是分析结果：\n```json\n{"type":"goal","data":{"text":"写报告"}}\n```\n完成。';
    const r = extractJSON(raw);
    expect(r).toEqual({ type: "goal", data: { text: "写报告" } });
  });

  it("提取 ``` 块（无 json 标记）", () => {
    const raw = '```\n{"type":"schedule"}\n```';
    const r = extractJSON(raw);
    expect(r).toEqual({ type: "schedule" });
  });

  it("从混杂文字中提取 JSON", () => {
    const raw = '根据你的输入，我认为：{"type":"goal","data":{"text":"跑步"}} 就是这样。';
    const r = extractJSON(raw);
    expect(r).toEqual({ type: "goal", data: { text: "跑步" } });
  });

  it("无效输入返回 null", () => {
    expect(extractJSON(null)).toBeNull();
    expect(extractJSON("")).toBeNull();
    expect(extractJSON("这只是普通文字")).toBeNull();
    expect(extractJSON("{invalid json}")).toBeNull();
  });

  it("处理嵌套 JSON", () => {
    const raw = '{"type":"update","data":{"changes":{"date":"2026-03-25"}}}';
    const r = extractJSON(raw);
    expect(r.data.changes.date).toBe("2026-03-25");
  });
});

describe("isRefusal", () => {
  it("检测英文 refusal", () => {
    expect(isRefusal("I cannot help with that request")).toBe(true);
    expect(isRefusal("As an AI language model, I'm not able to")).toBe(true);
    expect(isRefusal("I'm unable to process this")).toBe(true);
  });

  it("检测中文 refusal", () => {
    expect(isRefusal("抱歉，我无法完成这个请求")).toBe(true);
    expect(isRefusal("很抱歉，我不能帮助处理这个")).toBe(true);
  });

  it("正常响应不是 refusal", () => {
    expect(isRefusal('{"type":"schedule","data":{}}')).toBe(false);
    expect(isRefusal("好的，已处理")).toBe(false);
    expect(isRefusal(null)).toBe(false);
  });
});
