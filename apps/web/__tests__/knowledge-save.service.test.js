vi.mock("../app/api/lib/knowledge/extract.js", () => ({
  extractContent: vi.fn(),
  isInternalUrl: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/classify.js", () => ({
  classifyContent: vi.fn(),
  generateTitle: vi.fn(),
}));

import { saveKnowledge } from "../app/api/lib/services/knowledge-save.js";
import { extractContent, isInternalUrl } from "../app/api/lib/knowledge/extract.js";
import { classifyContent, generateTitle } from "../app/api/lib/knowledge/classify.js";
import { deriveCanonicalIdentity } from "../app/api/lib/knowledge/canonical-identity.js";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function makeRepo() {
  return {
    getByUrl: vi.fn(),
    getByExternalIdentity: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    enqueue: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private-writer");
  vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("INBOX_TOKEN", "test-token");
});

describe("saveKnowledge service", () => {
  it("dedupes external captures and creates traceable review work once", async () => {
    const repo = makeRepo();
    const reviewRepo = { upsertOpen: vi.fn().mockResolvedValue({ id: "review-1", status: "pending" }) };
    const activityRepo = { append: vi.fn().mockResolvedValue({ id: "event-1" }) };
    isInternalUrl.mockReturnValue(false);
    repo.getByExternalIdentity.mockResolvedValueOnce(null);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["AI"],
      one_line_summary: "summary",
    });
    mockFetch.mockResolvedValueOnce({ ok: false });
    repo.enqueue.mockResolvedValueOnce({ id: "queue-1" });
    repo.create.mockResolvedValueOnce({
      id: "knowledge-1",
      url: "https://example.com/ima",
      obsidian_path: "05-knowledge/IMA-Article-20260714.md",
      created_at: "2026-07-14T08:00:00.000Z",
      external_id: "ima-42",
    });

    const payload = {
      type: "url",
      content: "https://example.com/ima",
      channel: "ima",
      extracted: { title: "IMA Article", content: "Long enough IMA article content for direct ingestion and review." },
      external: { id: "ima-42" },
    };
    const result = await saveKnowledge(payload, {
      repo,
      reviewRepo,
      activityRepo,
      userId: "user-1",
    });

    expect(result.result).toMatchObject({
      status: "queued",
      canonical: { id: "knowledge-1", external_id: "ima-42" },
      lifecycle: { corpus_state: "pending", action_state: "pending", review_status: "pending" },
    });
    expect(reviewRepo.upsertOpen).toHaveBeenCalledTimes(1);
    expect(activityRepo.append).toHaveBeenCalledWith(expect.objectContaining({
      event_type: "knowledge.captured",
    }));

    repo.getByExternalIdentity.mockResolvedValueOnce({
      id: "knowledge-1",
      url: payload.content,
      title: "IMA Article",
      external_id: "ima-42",
    });
    const duplicate = await saveKnowledge(payload, {
      repo,
      reviewRepo,
      activityRepo,
      userId: "user-1",
    });
    expect(duplicate.result.status).toBe("duplicate");
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(reviewRepo.upsertOpen).toHaveBeenCalledTimes(1);
  });

  it("fail-soft: a save succeeds even when lifecycle recording is unavailable (pre-0012)", async () => {
    const repo = makeRepo();
    const reviewRepo = { upsertOpen: vi.fn().mockRejectedValue(new Error('relation "review_items" does not exist')) };
    const activityRepo = { append: vi.fn().mockRejectedValue(new Error('relation "activity_events" does not exist')) };
    isInternalUrl.mockReturnValue(false);
    repo.getByExternalIdentity.mockResolvedValueOnce(null);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({ folder: "05-knowledge", tags: [], one_line_summary: "s" });
    mockFetch.mockResolvedValueOnce({ ok: false });
    repo.enqueue.mockResolvedValueOnce({ id: "queue-1" });
    repo.create.mockResolvedValueOnce({
      id: "knowledge-2",
      url: "https://example.com/pre-0012",
      obsidian_path: "05-knowledge/x.md",
      created_at: "2026-07-14T08:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/pre-0012",
      channel: "manual",
      extracted: { title: "T", content: "Body long enough for ingestion checks in this focused test." },
    }, { repo, reviewRepo, activityRepo, userId: "user-1" });

    expect(result.result.status).toBe("queued");
    expect(result.result.canonical.id).toBe("knowledge-2");
    expect(result.result.ok).toBe(true);
  });

  it("returns 400 for internal URL", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(true);

    const result = await saveKnowledge({
      type: "url",
      content: "http://localhost/test",
      channel: "telegram",
    }, { repo });

    expect(result).toEqual({ error: "Invalid URL (internal address)", statusCode: 400 });
  });

  it("returns duplicate when URL already exists", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce({
      id: "existing-1",
      url: "https://example.com",
      title: "Saved",
      tags: ["AI"],
      obsidian_path: "05-knowledge/saved.md",
      created_at: "2026-04-20T10:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com",
      channel: "telegram",
    }, { repo });

    expect(result.result.status).toBe("duplicate");
    expect(result.result.title).toBe("Saved");
    expect(result.result.canonical.id).toBe("existing-1");
    expect(result.result.materialization.sync_status).toBe("already_exists");
    expect(result.result.duplicate.existing_obsidian_path).toBe("05-knowledge/saved.md");
  });

  it("saves extracted URL content directly to obsidian when online", async () => {
    const repo = makeRepo();
    const digestGenerator = vi.fn().mockResolvedValue(undefined);
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["AI"],
      one_line_summary: "summary",
    });
    mockFetch
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "saved-1",
      url: "https://example.com",
      obsidian_path: "05-knowledge/Example-Article-20260420.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com",
      channel: "chrome_clipper",
      extracted: {
        title: "Example Article",
        content: "This is enough extracted content to skip refetching.",
      },
    }, { repo, generateDigestOnSave: digestGenerator });

    expect(result.result.ok).toBe(true);
    expect(result.result.status).toBe("saved");
    expect(result.result.canonical.id).toBe("saved-1");
    expect(result.result.materialization.sync_status).toBe("materialized");
    expect(repo.create).toHaveBeenCalledOnce();
    expect(repo.enqueue).not.toHaveBeenCalled();
    expect(digestGenerator).not.toHaveBeenCalled();
  });

  it("queues text content when obsidian is offline", async () => {
    const repo = makeRepo();
    const digestGenerator = vi.fn().mockResolvedValue(undefined);
    generateTitle.mockResolvedValueOnce("Generated Title");
    classifyContent.mockResolvedValueOnce({
      folder: "00-inbox",
      tags: [],
      one_line_summary: "quick note",
    });
    mockFetch.mockResolvedValueOnce({ ok: false });
    repo.enqueue.mockResolvedValueOnce({ id: "queue-123" });
    repo.create.mockResolvedValueOnce({
      id: "saved-note-1",
      url: "note://stable-id",
      obsidian_path: "00-inbox/Generated-Title-20260420.md",
      created_at: "2026-04-20T12:05:00.000Z",
    });

    const result = await saveKnowledge({
      type: "text",
      content: "A long enough note to be saved into the knowledge pipeline.",
      channel: "mobile_clip",
    }, { repo, generateDigestOnSave: digestGenerator });

    expect(result.result.ok).toBe(true);
    expect(result.result.status).toBe("queued");
    expect(result.result.materialization.queue_id).toBe("queue-123");
    expect(result.result.materialization.sync_status).toBe("pending_sync");
    expect(repo.enqueue).toHaveBeenCalledOnce();
    expect(repo.create).toHaveBeenCalledOnce();
    expect(digestGenerator).not.toHaveBeenCalled();
  });

  it("forwards the request signal to title generation and classification", async () => {
    const repo = makeRepo();
    const signal = new AbortController().signal;
    generateTitle.mockResolvedValueOnce("Generated Title");
    classifyContent.mockResolvedValueOnce({ folder: "00-inbox", tags: [], one_line_summary: "quick note" });
    mockFetch.mockResolvedValueOnce({ ok: false });
    repo.enqueue.mockResolvedValueOnce({ id: "queue-1" });
    repo.create.mockResolvedValueOnce({ id: "saved-1", url: "note://x", obsidian_path: "00-inbox/x.md", created_at: "2026-04-20T12:05:00.000Z" });
    await saveKnowledge({ type: "text", content: "A long enough note to be saved into the knowledge pipeline.", channel: "mobile_clip" }, { repo, signal });
    // No resolved user in this legacy call: the billed tenant is null and the client fails closed.
    expect(generateTitle.mock.calls.at(-1)[1]).toEqual({ signal, userId: null });
    expect(classifyContent.mock.calls.at(-1)[1]).toEqual({ signal, userId: null });
  });

  it("uses a finished preExtracted bookmark instead of fetching again", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({ folder: "00-inbox", tags: [], one_line_summary: "s" });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({ id: "saved-pre", url: "https://example.com/pre", obsidian_path: "00-inbox/x.md", created_at: "2026-04-20T12:10:00.000Z" });
    const extractCallsBefore = extractContent.mock.calls.length;
    await saveKnowledge({ type: "url", content: "https://example.com/pre", channel: "telegram" },
      { repo, preExtracted: { title: "https://example.com/pre", content: "", source_type: "bookmark" } });
    expect(extractContent.mock.calls.length).toBe(extractCallsBefore);
    expect(repo.create).toHaveBeenCalledOnce();
  });

  it("refetches content when only extracted title is present", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    extractContent.mockResolvedValueOnce({
      title: "Original URL",
      content: "",
      source_type: "bookmark",
    });
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["misc"],
      one_line_summary: "summary",
    });
    mockFetch
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "saved-2",
      url: "https://example.com/refetch",
      obsidian_path: "00-inbox/Clipper-Title-20260420.md",
      created_at: "2026-04-20T12:10:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/refetch",
      channel: "chrome_clipper",
      extracted: {
        title: "Clipper Title",
      },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined) });

    expect(extractContent).toHaveBeenCalledWith("https://example.com/refetch");
    expect(result.result.title).toBe("Clipper Title");
    expect(result.result.folder).toBe("00-inbox");
    expect(result.result.canonical.id).toBe("saved-2");
  });
});

describe("saveKnowledge — canonical identity (M1)", () => {
  it("stamps a stable canonical_id derived from title+url, not from the row id", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["AI"],
      one_line_summary: "summary",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "row-abc",
      url: "https://example.com/graphrag",
      obsidian_path: "05-knowledge/GraphRAG-20260420.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/graphrag",
      channel: "chrome_clipper",
      extracted: { title: "GraphRAG explained", content: "Body text long enough to skip refetching and keep exactly as extracted." },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined) });

    const expected = deriveCanonicalIdentity({
      title: "GraphRAG explained",
      url: "https://example.com/graphrag",
    }).canonicalId;

    expect(result.result.canonical.canonical_id).toBe(expected);
    // stable id is NOT the mutable row id
    expect(result.result.canonical.canonical_id).not.toBe("row-abc");
    expect(result.result.canonical.identity_signal).toBe("url");
  });

  it("reuses the same canonical_id when a known URL is re-saved (duplicate path)", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce({
      id: "existing-9",
      url: "https://example.com/dup",
      title: "Dup Title",
      tags: [],
      obsidian_path: "05-knowledge/dup.md",
      created_at: "2026-04-20T10:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/dup",
      channel: "telegram",
    }, { repo });

    const expected = deriveCanonicalIdentity({
      title: "Dup Title",
      url: "https://example.com/dup",
    }).canonicalId;

    expect(result.result.status).toBe("duplicate");
    expect(result.result.canonical.canonical_id).toBe(expected);
  });

  it("persists the canonical layer and surfaces content_item_id / source_asset_id", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["AI"],
      one_line_summary: "summary",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "row-77",
      url: "https://example.com/canon",
      obsidian_path: "05-knowledge/Canon-20260420.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    const persistCanonical = vi.fn().mockResolvedValue({ contentItemId: "ci-1", assetId: "sa-1" });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/canon",
      channel: "chrome_clipper",
      extracted: { title: "Canonical Article", content: "Body text that is comfortably longer than the fifty character fast-path threshold so no refetch happens." },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined), persistCanonical });

    const expectedId = deriveCanonicalIdentity({
      title: "Canonical Article",
      url: "https://example.com/canon",
    }).canonicalId;

    expect(persistCanonical).toHaveBeenCalledOnce();
    const arg = persistCanonical.mock.calls[0][0];
    expect(arg.identity.canonicalId).toBe(expectedId);
    expect(arg.url).toBe("https://example.com/canon");
    expect(arg.savedUrlId).toBe("row-77");
    expect(result.result.canonical.content_item_id).toBe("ci-1");
    expect(result.result.canonical.source_asset_id).toBe("sa-1");
    // stable identity still present alongside the row ids
    expect(result.result.canonical.canonical_id).toBe(expectedId);
  });

  it("fires background grain enrichment with the content_item_id after canonical persist", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({ folder: "05-knowledge", tags: [], one_line_summary: "s" });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "row-g",
      url: "https://example.com/grain",
      obsidian_path: "05-knowledge/grain.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });
    const persistCanonical = vi.fn().mockResolvedValue({ contentItemId: "ci-grain", assetId: "sa-1" });
    const enrichGrains = vi.fn().mockResolvedValue({ count: 3 });

    await saveKnowledge({
      type: "url",
      content: "https://example.com/grain",
      channel: "chrome_clipper",
      extracted: { title: "Grain Source", content: "Body text long enough to satisfy the fast path and grain extraction alike." },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined), persistCanonical, enrichGrains });

    expect(enrichGrains).toHaveBeenCalledOnce();
    const arg = enrichGrains.mock.calls[0][0];
    expect(arg.contentItemId).toBe("ci-grain");
    expect(arg.title).toBe("Grain Source");
    expect(arg.content).toContain("Body text");
  });

  it("does not fire grain enrichment when canonical persist yielded no content_item", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({ folder: "05-knowledge", tags: [], one_line_summary: "s" });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "row-h", url: "https://example.com/y", obsidian_path: "05-knowledge/y.md", created_at: "2026-04-20T12:00:00.000Z",
    });
    const enrichGrains = vi.fn().mockResolvedValue({ count: 0 });

    await saveKnowledge({
      type: "url",
      content: "https://example.com/y",
      channel: "telegram",
      extracted: { title: "Y", content: "Body text long enough for the fast path but canonical persistence returns null here." },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined), persistCanonical: vi.fn().mockResolvedValue(null), enrichGrains });

    expect(enrichGrains).not.toHaveBeenCalled();
  });

  it("still returns ok when canonical persistence returns null (fail-safe wiring)", async () => {
    const repo = makeRepo();
    isInternalUrl.mockReturnValueOnce(false);
    repo.getByUrl.mockResolvedValueOnce(null);
    classifyContent.mockResolvedValueOnce({ folder: "05-knowledge", tags: [], one_line_summary: "s" });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
    repo.create.mockResolvedValueOnce({
      id: "row-88",
      url: "https://example.com/x",
      obsidian_path: "05-knowledge/x.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com/x",
      channel: "telegram",
      extracted: { title: "X", content: "Body text that is comfortably longer than the fifty character fast-path threshold so no refetch occurs." },
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined), persistCanonical: vi.fn().mockResolvedValue(null) });

    expect(result.result.ok).toBe(true);
    expect(result.result.canonical.content_item_id).toBeNull();
    expect(result.result.canonical.canonical_id).toBeTruthy();
  });

  it("never breaks a save when identity cannot be derived (fail-safe)", async () => {
    const repo = makeRepo();
    generateTitle.mockResolvedValueOnce("");
    classifyContent.mockResolvedValueOnce({ folder: "00-inbox", tags: [], one_line_summary: "" });
    mockFetch.mockResolvedValueOnce({ ok: false });
    repo.enqueue.mockResolvedValueOnce({ id: "q-1" });
    repo.create.mockResolvedValueOnce({
      id: "row-empty",
      url: null,
      obsidian_path: "00-inbox/x.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    // text note with empty title AND empty content → no identity signal
    const result = await saveKnowledge({
      type: "text",
      content: "   ",
      channel: "mobile_clip",
    }, { repo, generateDigestOnSave: vi.fn().mockResolvedValue(undefined) });

    expect(result.result.ok).toBe(true);
    expect(result.result.canonical.canonical_id).toBeNull();
  });
});
