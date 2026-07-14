import { describe, expect, it, vi } from "vitest";
import { buildImaPayload, importImaRecord } from "../scripts/import-ima-note.mjs";

describe("IMA import adapter", () => {
  it("maps an IMA export to canonical ingest without choosing a vault path", async () => {
    const payload = buildImaPayload({
      id: "ima-42",
      title: "Agent systems",
      url: "https://example.com/agent",
      markdown: "Long article body",
      source_path: "陈斌的知识库/AI/Agent systems.md",
    });
    expect(payload).toMatchObject({
      type: "url",
      channel: "ima",
      external: { id: "ima-42" },
    });
    expect(JSON.stringify(payload)).not.toContain("obsidian_path");

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ status: "queued" }),
    }));
    await importImaRecord(payload, {
      endpoint: "https://osbornpa.com/api/knowledge-save",
      token: "token",
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
