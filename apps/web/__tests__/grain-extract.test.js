// grain-extract.js — turn a content_item body into citation-ready grains.
// The LLM does the semantic split; the module owns validation, ordinal
// assignment, and a deterministic paragraph fallback so a grain array is
// ALWAYS produced (extraction never throws, never returns junk).

import { describe, it, expect, vi } from "vitest";
import { extractGrains, extractGrainsStrict, GRAIN_KINDS } from "../app/api/lib/knowledge/grain-extract.js";

const longBody = [
  "Hyperscaler capex guidance was raised to $310B for 2026, up 22% year over year.",
  "The bear case concentrates in inference, where custom silicon is 40-55% cheaper per token.",
  "Ultimately, power availability — not chip supply — is the binding constraint through 2028.",
].join("\n\n");

describe("extractGrains — LLM path", () => {
  it("parses grains, assigns sequential ordinals, and keeps valid kinds", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(
      JSON.stringify({
        grains: [
          { kind: "data", text: "Hyperscaler capex 2026 guidance $310B (+22% YoY).", quote: "raised to $310B" },
          { kind: "claim", text: "Inference is the bear case for merchant GPUs." },
          { kind: "conclusion", text: "Power, not chips, is the binding constraint through 2028." },
        ],
      }),
    );

    const grains = await extractGrains({ title: "NVDA thesis", content: longBody }, { chatCompletion });

    expect(grains).toHaveLength(3);
    expect(grains.map((g) => g.ordinal)).toEqual([0, 1, 2]);
    expect(grains[0].kind).toBe("data");
    expect(grains[0].text).toContain("$310B");
    expect(grains[0].quote).toBe("raised to $310B");
    expect(grains[2].kind).toBe("conclusion");
  });

  it("coerces an unknown kind to 'context'", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(
      JSON.stringify({ grains: [{ kind: "wildly-invalid", text: "some statement" }] }),
    );
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion });
    expect(grains[0].kind).toBe("context");
    expect(GRAIN_KINDS).toContain(grains[0].kind);
  });

  it("drops empty / whitespace-only grains before assigning ordinals", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(
      JSON.stringify({
        grains: [
          { kind: "claim", text: "  " },
          { kind: "data", text: "Real grain." },
          { kind: "claim", text: "" },
        ],
      }),
    );
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion });
    expect(grains).toHaveLength(1);
    expect(grains[0].ordinal).toBe(0);
    expect(grains[0].text).toBe("Real grain.");
  });

  it("caps the number of grains at the configured max", async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ kind: "context", text: `grain ${i}` }));
    const chatCompletion = vi.fn().mockResolvedValue(JSON.stringify({ grains: many }));
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion, maxGrains: 8 });
    expect(grains).toHaveLength(8);
    expect(grains.at(-1).ordinal).toBe(7);
  });
});

describe("extractGrains — deterministic fallback", () => {
  it("falls back to paragraph grains when the LLM throws", async () => {
    const chatCompletion = vi.fn().mockRejectedValue(new Error("LLM down"));
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion });
    expect(grains).toHaveLength(3); // three paragraphs
    expect(grains.every((g) => g.kind === "context")).toBe(true);
    expect(grains.map((g) => g.ordinal)).toEqual([0, 1, 2]);
    expect(grains[0].text).toContain("Hyperscaler capex");
  });

  it("falls back when the LLM returns unparseable JSON", async () => {
    const chatCompletion = vi.fn().mockResolvedValue("not json at all {{{");
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion });
    expect(grains.length).toBeGreaterThan(0);
    expect(grains.every((g) => g.kind === "context")).toBe(true);
  });

  it("falls back when the LLM returns an empty grain list", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(JSON.stringify({ grains: [] }));
    const grains = await extractGrains({ title: "t", content: longBody }, { chatCompletion });
    expect(grains.length).toBeGreaterThan(0);
  });
});

describe("extractGrains — guards", () => {
  it("returns [] for too-short content without calling the LLM", async () => {
    const chatCompletion = vi.fn();
    const grains = await extractGrains({ title: "t", content: "tiny" }, { chatCompletion });
    expect(grains).toEqual([]);
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("never throws even with no chatCompletion provided and short content", async () => {
    const grains = await extractGrains({ title: "t", content: "" });
    expect(grains).toEqual([]);
  });
});

describe("grain task binding", () => {
  it("calls chatCompletion with the grain task and forwards the signal", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(JSON.stringify({ grains: [] }));
    const signal = new AbortController().signal;
    await extractGrains({ title: "t", content: "x".repeat(2000) }, { chatCompletion, signal });
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ task: "grain", signal });
  });
});

describe("extractGrainsStrict (job mode, knowledge loop item 7)", () => {
  const body = "第一段：模型在基准上提升了 12%。\n\n第二段：作者认为开源会加速迭代。".repeat(3);
  const llm = (payload) => vi.fn(async () => (typeof payload === "string" ? payload : JSON.stringify(payload)));

  it("returns validated grains with ordinals, keeping only quotes found in the source", async () => {
    const out = await extractGrainsStrict({ title: "T", content: body }, { chatCompletion: llm({ grains: [
      { kind: "data", text: " 模型提升了 12% ", quote: "提升了 12%" },
      { kind: "conclusion", text: "开源加速迭代", quote: "not in the source" },
    ] }) });
    expect(out).toEqual([
      { ordinal: 0, kind: "data", text: "模型提升了 12%", quote: "提升了 12%" },
      { ordinal: 1, kind: "conclusion", text: "开源加速迭代", quote: null },
    ]);
  });

  it("returns [] only for a body that is too short", async () => {
    const chatCompletion = vi.fn();
    expect(await extractGrainsStrict({ content: "short" }, { chatCompletion })).toEqual([]);
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("throws instead of falling back to paragraphs", async () => {
    await expect(extractGrainsStrict({ content: body }, { chatCompletion: vi.fn().mockRejectedValue(new Error("down")) }))
      .rejects.toMatchObject({ code: "GRAIN_LLM_FAILED" });
    for (const bad of ["not json", { grains: [] }, { nope: 1 }, { grains: [{ kind: "opinion", text: "x" }, { kind: "claim", text: " " }] }]) {
      await expect(extractGrainsStrict({ content: body }, { chatCompletion: llm(bad) })).rejects.toMatchObject({ code: "GRAIN_OUTPUT_INVALID" });
    }
  });

  it("drops unknown kinds and caps count and length", async () => {
    const grains = Array.from({ length: 30 }, (_, i) => ({ kind: i === 0 ? "opinion" : "claim", text: "x".repeat(700) }));
    const out = await extractGrainsStrict({ content: body }, { chatCompletion: llm({ grains }) });
    expect(out).toHaveLength(24);
    expect(out.every(g => g.kind === "claim" && g.text.length === 600)).toBe(true);
  });
});
