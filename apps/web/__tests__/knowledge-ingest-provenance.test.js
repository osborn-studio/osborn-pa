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

  it("scopes external lookup by user", async () => {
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

  });

  it("lifecycle updates go through the fenced service RPC, scoped by user", async () => {
    const rpc = vi.fn(async () => ({ data: { ok: true, changed: true }, error: null }));
    const from = vi.fn();
    supabase.getSupabase.mockReturnValue({ rpc, from });
    const repo = createKnowledgeRepository();

    await expect(repo.updateLifecycle("saved-1", { action_state: "converted", corpus_state: "ready" }, { userId: "user-1" }))
      .resolves.toEqual({ ok: true, changed: true });
    expect(rpc).toHaveBeenCalledWith("knowledge_lifecycle_convert", { p_user: "user-1", p_saved: "saved-1", p_corpus_ready: true });
    await repo.updateLifecycle("saved-1", { action_state: "converted" }, { userId: "user-1" });
    expect(rpc).toHaveBeenLastCalledWith("knowledge_lifecycle_convert", { p_user: "user-1", p_saved: "saved-1", p_corpus_ready: false });
    expect(from).not.toHaveBeenCalled();
  });

  it("lifecycle updates refuse without a user, report missing rows and surface RPC errors", async () => {
    const rpc = vi.fn();
    supabase.getSupabase.mockReturnValue({ rpc });
    const repo = createKnowledgeRepository();
    await expect(repo.updateLifecycle("saved-1", { action_state: "converted" })).rejects.toThrow("user_scope_required");
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { ok: false, code: "NOT_FOUND" }, error: null });
    await expect(repo.updateLifecycle("saved-1", { action_state: "converted" }, { userId: "user-1" })).rejects.toThrow("knowledge_not_found");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "55P03", message: "lock timeout" } });
    await expect(repo.updateLifecycle("saved-1", { action_state: "converted" }, { userId: "user-1" })).rejects.toMatchObject({ code: "55P03" });
    // Only the converted transition exists; anything else is a programming error.
    await expect(repo.updateLifecycle("saved-1", { action_state: "archived" }, { userId: "user-1" })).rejects.toThrow("unsupported_lifecycle_patch");
  });

  it("ownsSaved is a read-only, user-scoped existence check", async () => {
    const calls = [];
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((col, val) => { calls.push([col, val]); return query; }),
      maybeSingle: vi.fn(async () => ({ data: calls.length ? { id: "saved-1" } : null, error: null })),
    };
    const from = vi.fn(() => query);
    supabase.getSupabase.mockReturnValue({ from });
    const repo = createKnowledgeRepository();
    await expect(repo.ownsSaved("saved-1", { userId: "user-1" })).resolves.toBe(true);
    expect(from).toHaveBeenCalledWith("saved_urls");
    expect(query.select).toHaveBeenCalledWith("id");
    expect(calls).toEqual([["id", "saved-1"], ["user_id", "user-1"]]);
    await expect(repo.ownsSaved("saved-1", {})).rejects.toThrow("user_scope_required");
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(repo.ownsSaved("missing", { userId: "user-1" })).resolves.toBe(false);
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    await expect(repo.ownsSaved("saved-1", { userId: "user-1" })).rejects.toMatchObject({ code: "57014" });
  });
});
