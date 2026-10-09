// __tests__/knowledge-repo-client.test.js
// The knowledge repository must route EVERY saved_urls / articles_queue
// operation through an injected Supabase client. Production enables
// owner-only RLS on both tables, so the canonical ingest path composes the
// repository with the service client — a repository that silently falls
// back to the anon client violates RLS and breaks canonical saves.

import { describe, it, expect, vi } from "vitest";
import { createKnowledgeRepository } from "../app/api/lib/repositories/knowledge-supabase.js";

function chainMock({ single = { data: { id: "k1" }, error: null }, maybeSingle = { data: null, error: null } } = {}) {
  const chain = {};
  for (const m of ["from", "select", "insert", "update", "delete", "eq", "order", "limit"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.single = vi.fn(async () => single);
  chain.maybeSingle = vi.fn(async () => maybeSingle);
  return chain;
}

describe("createKnowledgeRepository client injection", () => {
  it("create() inserts saved_urls through the injected client with an explicit owner", async () => {
    const sb = chainMock();
    const repo = createKnowledgeRepository({ userId: "u1" }, { supabase: sb });
    const rec = await repo.create({ url: "https://example.com", title: "T" });
    expect(sb.from).toHaveBeenCalledWith("saved_urls");
    expect(sb.insert.mock.calls.at(-1)[0].user_id).toBe("u1");
    expect(rec.id).toBe("k1");
  });

  it("create() refuses an unscoped repository before touching the client (P0-a3)", async () => {
    const sb = chainMock();
    const repo = createKnowledgeRepository({}, { supabase: sb });
    await expect(repo.create({ url: "https://example.com", title: "T" })).rejects.toMatchObject({ code: "USER_REQUIRED" });
    expect(sb.insert).not.toHaveBeenCalled();
  });

  it("create() fails closed when the insert returns no canonical record", async () => {
    const sb = chainMock({ single: { data: null, error: null }, maybeSingle: { data: null, error: null } });
    const repo = createKnowledgeRepository({ userId: "u1" }, { supabase: sb });
    await expect(repo.create({ url: "https://example.com", title: "T" }))
      .rejects.toThrow(/no canonical record/);
  });

  it("getByUrl() reads saved_urls through the injected client", async () => {
    const sb = chainMock({ maybeSingle: { data: null, error: null } });
    const repo = createKnowledgeRepository({}, { supabase: sb });
    await repo.getByUrl("https://example.com");
    expect(sb.from).toHaveBeenCalledWith("saved_urls");
    expect(sb.maybeSingle).toHaveBeenCalled();
  });

  it("getByUrl() scopes duplicate detection by user_id when the bound scope reads", async () => {
    const sb = chainMock({ maybeSingle: { data: null, error: null } });
    const repo = createKnowledgeRepository({ userId: "u1", scopeReads: true }, { supabase: sb });
    await repo.getByUrl("https://example.com");
    expect(sb.eq).toHaveBeenCalledWith("user_id", "u1");
  });

  it("getByExternalIdentity() reads through the injected client", async () => {
    const sb = chainMock({ maybeSingle: { data: { id: "k1" }, error: null } });
    const repo = createKnowledgeRepository({}, { supabase: sb });
    const rec = await repo.getByExternalIdentity({ userId: "u1", channel: "ima", externalId: "ima-42" });
    expect(sb.from).toHaveBeenCalledWith("saved_urls");
    expect(rec.id).toBe("k1");
  });

  it("enqueue() inserts articles_queue through the injected client and stamps user_id", async () => {
    const sb = chainMock({ single: { data: { id: "q1" }, error: null } });
    const repo = createKnowledgeRepository({}, { supabase: sb });
    await repo.enqueue({ title: "T", content: "C", folder: "F", filename: "f.md", userId: "u1" });
    expect(sb.from).toHaveBeenCalledWith("articles_queue");
    const inserted = sb.insert.mock.calls.at(-1)[0];
    expect(inserted.user_id).toBe("u1");
  });
});
