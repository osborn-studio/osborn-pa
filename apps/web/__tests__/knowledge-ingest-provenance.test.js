import { beforeEach, describe, expect, it, vi } from "vitest";
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";

const supabase = vi.hoisted(() => ({
  checkDuplicate: vi.fn(),
  enqueue: vi.fn(),
  findByExternalIdentity: vi.fn(),
  getSupabase: vi.fn(),
  recordSavedUrl: vi.fn(),
  applyReadScope: (query) => query,
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => supabase);

import { createKnowledgeRepository } from "../app/api/lib/repositories/knowledge-supabase.js";

describe("knowledge ingest provenance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("normalizes optional external provenance without changing legacy payloads", () => {
    expect(createKnowledgeSavePayload({
      type: "url",
      content: "https://example.com",
      channel: "ima",
      external: {
        id: "ima-42",
        source_path: "陈斌的知识库/AI/article.md",
        source_name: "IMA",
        imported_at: "2026-07-14T08:00:00.000Z",
      },
    })).toMatchObject({
      channel: "ima",
      external: {
        id: "ima-42",
        source_path: "陈斌的知识库/AI/article.md",
        source_name: "IMA",
      },
    });
    expect(createKnowledgeSavePayload({ type: "url", content: "https://example.com" }).external)
      .toBeUndefined();
  });

  it("scopes external lookup and lifecycle updates by user", async () => {
    supabase.findByExternalIdentity.mockResolvedValue({ id: "saved-1" });
    const query = { error: null };
    const updateEq = vi.fn(() => query);
    query.eq = updateEq;
    const update = vi.fn(() => query);
    const from = vi.fn(() => ({ update }));
    supabase.getSupabase.mockReturnValue({ from });
    const repo = createKnowledgeRepository();

    await expect(repo.getByExternalIdentity({
      channel: "ima",
      externalId: "ima-42",
      userId: "user-1",
    }))
      .resolves.toEqual({ id: "saved-1" });
    expect(supabase.findByExternalIdentity).toHaveBeenCalledWith({
      userId: "user-1",
      channel: "ima",
      externalId: "ima-42",
    }, null);

    await repo.updateLifecycle("saved-1", { action_state: "converted" }, { userId: "user-1" });
    expect(from).toHaveBeenCalledWith("saved_urls");
    expect(update).toHaveBeenCalledWith({ action_state: "converted" });
    expect(updateEq).toHaveBeenNthCalledWith(1, "id", "saved-1");
    expect(updateEq).toHaveBeenNthCalledWith(2, "user_id", "user-1");
  });
});
