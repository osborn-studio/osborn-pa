// These cases exercise an active legacy deployment, independent of host markers.
vi.mock("../lib/local/legacy-knowledge-consumer-policy.js", () => ({
  legacyKnowledgeConsumerState: vi.fn(() => ({ active: true, code: "LEGACY_KNOWLEDGE_ACTIVE" })),
}));

// __tests__/knowledge-save.test.js — Main endpoint tests (KS-01 to KS-15)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Mock Supabase module
// The legacy bearers resolve to the owner (P0-b2: no unscoped "null user" save any more), so the
// owner's legacy path runs with a service client; the channel import and the canonical-body guard
// step aside so these cases keep exercising the legacy pipeline.
vi.mock("../app/api/lib/knowledge/supabase.js", () => {
  const chain = new Proxy({}, { get: (_t, prop) => prop === "then" ? (r) => r({ data: null, error: null }) : () => chain });
  return {
    checkDuplicate: vi.fn(),
    recordSavedUrl: vi.fn(),
    enqueue: vi.fn(),
    generateDigestOnSave: vi.fn(),
    getServiceSupabase: vi.fn(() => ({ from: () => chain, rpc: async () => ({ data: null, error: null }) })),
  };
});
vi.mock("../app/api/lib/knowledge/channel-import.js", () => ({
  channelImportEligible: () => false,
  guardLegacySave: async () => null,
  importChannelArticle: async () => ({ fallback: true }),
}));

// Mock extract module
vi.mock("../app/api/lib/knowledge/extract.js", async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    extractContent: vi.fn(),
  };
});

// Mock classify module
vi.mock("../app/api/lib/knowledge/classify.js", () => ({
  classifyContent: vi.fn(),
  generateTitle: vi.fn(),
}));

// Mock global fetch (for obsidian health/write)
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { POST } from "../app/api/knowledge-save/route.js";
import { checkDuplicate, recordSavedUrl, enqueue, generateDigestOnSave } from "../app/api/lib/knowledge/supabase.js";
import { extractContent } from "../app/api/lib/knowledge/extract.js";
import { classifyContent, generateTitle } from "../app/api/lib/knowledge/classify.js";

const TOKEN = "test-token-123";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private-writer");
  vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("INBOX_TOKEN", TOKEN);
  // P0-b2: the legacy bearers resolve to the owner; with no owner configured nothing resolves (401).
  vi.stubEnv("OWNER_USER_ID", "9f250d89-20be-47bc-9e69-2d8e64ee88e9");
  generateDigestOnSave.mockResolvedValue(undefined);
});

function makeRequest(body, token = TOKEN) {
  return new Request("http://localhost:3000/api/knowledge-save", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

// ── Auth ──

describe("Auth", () => {
  it("KS-01: no token → 401", async () => {
    const req = new Request("http://localhost:3000/api/knowledge-save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "url", content: "https://example.com", channel: "telegram" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("KS-02: wrong token → 401", async () => {
    const req = makeRequest({ type: "url", content: "https://example.com" }, "wrong-token");
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("KS-02b: private INTEGRATION_TOKEN is accepted at the route gate", async () => {
    vi.stubEnv("INTEGRATION_TOKEN", "private-integ-token");
    checkDuplicate.mockResolvedValue({ isDuplicate: false });
    recordSavedUrl.mockResolvedValue({ id: "id-1", url: "https://example.com" });
    enqueue.mockResolvedValue({ ok: true });
    extractContent.mockResolvedValue({ title: "T", content: "C" });
    classifyContent.mockResolvedValue({ folder: "F", tags: [] });
    mockFetch.mockResolvedValue({ ok: false });
    const req = makeRequest(
      { type: "url", content: "https://example.com" },
      "private-integ-token",
    );
    const res = await POST(req);
    expect(res.status).not.toBe(401);
  });
});

// ── Input Validation ──

describe("Input Validation", () => {
  it("KS-03: type=url, content empty → 400", async () => {
    const res = await POST(makeRequest({ type: "url", content: "" }));
    expect(res.status).toBe(400);
  });

  it("KS-04: type=text, content empty → 400", async () => {
    const res = await POST(makeRequest({ type: "text", content: "" }));
    expect(res.status).toBe(400);
  });

  it("KS-05: invalid type → 400", async () => {
    const res = await POST(makeRequest({ type: "image", content: "something" }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("type");
  });
});

// ── URL Dedup ──

describe("URL Dedup", () => {
  it("KS-06: new URL → normal processing → 200", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce({
      title: "Test Article",
      content: "Some content here",
      source_type: "webpage",
    });
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["测试"],
      one_line_summary: "测试摘要",
    });
    // Health check — online
    mockFetch.mockResolvedValueOnce({ ok: true });
    // Write to obsidian
    mockFetch.mockResolvedValueOnce({ ok: true });
    recordSavedUrl.mockResolvedValueOnce({
      id: "saved-1",
      url: "https://example.com/new",
      obsidian_path: "05-knowledge/Test-Article-20260420.md",
      created_at: "2026-04-20T12:00:00.000Z",
    });

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/new", channel: "telegram" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.title).toBe("Test Article");
    expect(json.folder).toBe("05-knowledge");
    expect(json.status).toBe("saved");
    expect(json.canonical.id).toBe("saved-1");
    expect(json.materialization.sync_status).toBe("materialized");
  });

  it("KS-07: duplicate URL → returns duplicate → 200", async () => {
    checkDuplicate.mockResolvedValueOnce({
      isDuplicate: true,
      existingRecord: {
        id: "existing-1",
        url: "https://example.com/existing",
        title: "Already Saved",
        tags: ["AI"],
        obsidian_path: "05-knowledge/Already-Saved-20260419.md",
        created_at: "2026-04-19T12:00:00.000Z",
      },
    });

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/existing", channel: "telegram" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.status).toBe("duplicate");
    expect(json.title).toBe("Already Saved");
    expect(json.canonical.id).toBe("existing-1");
    expect(json.duplicate.existing_obsidian_path).toContain("Already-Saved");
  });
});

// ── URL Processing ──

describe("URL Processing", () => {
  function setupUrlMocks(extracted, classified) {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce(extracted);
    classifyContent.mockResolvedValueOnce(classified);
    mockFetch.mockResolvedValueOnce({ ok: true }); // health
    mockFetch.mockResolvedValueOnce({ ok: true }); // write
    recordSavedUrl.mockResolvedValueOnce({
      id: "saved-yt-1",
      url: "https://www.youtube.com/watch?v=abc123",
      obsidian_path: "05-knowledge/YouTube-abc123-20260420.md",
      created_at: "2026-04-20T12:10:00.000Z",
    });
  }

  it("KS-08: normal webpage → Readability → classify → saved", async () => {
    setupUrlMocks(
      { title: "AI文章", content: "AI内容...", source_type: "webpage" },
      { folder: "05-knowledge", tags: ["AI"], one_line_summary: "AI摘要" }
    );

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/ai", channel: "telegram" })
    );
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.folder).toBe("05-knowledge");
    expect(json.status).toBe("saved");
  });

  it("KS-09: YouTube URL → captions → classify → saved", async () => {
    setupUrlMocks(
      { title: "YouTube: abc123", content: "字幕内容...", source_type: "youtube" },
      { folder: "05-knowledge", tags: ["视频", "技术"], one_line_summary: "技术视频" }
    );

    const res = await POST(
      makeRequest({ type: "url", content: "https://www.youtube.com/watch?v=abc123", channel: "telegram" })
    );
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.status).toBe("saved");
  });

  it("KS-10: WeChat URL → fallback extraction → saved", async () => {
    setupUrlMocks(
      { title: "微信文章标题", content: "微信内容...", source_type: "wechat" },
      { folder: "05-knowledge", tags: ["微信"], one_line_summary: "微信摘要" }
    );

    const res = await POST(
      makeRequest({ type: "url", content: "https://mp.weixin.qq.com/s/abc", channel: "wechat" })
    );
    const json = await res.json();
    expect(json.ok).toBe(true);
  });

  it("KS-11: all extraction fails → bookmark → 00-inbox", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce({
      title: "https://broken.com/page",
      content: "",
      source_type: "bookmark",
    });
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: [],
      one_line_summary: "书签",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }); // health
    mockFetch.mockResolvedValueOnce({ ok: true }); // write
    recordSavedUrl.mockResolvedValueOnce({
      id: "saved-wx-1",
      url: "https://mp.weixin.qq.com/s/abc",
      obsidian_path: "05-knowledge/WeChat-20260420.md",
      created_at: "2026-04-20T12:11:00.000Z",
    });

    const res = await POST(
      makeRequest({ type: "url", content: "https://broken.com/page", channel: "telegram" })
    );
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.folder).toBe("00-inbox"); // Bookmark override
  });

  it("SSRF: internal URL → 400", async () => {
    const res = await POST(
      makeRequest({ type: "url", content: "http://192.168.1.1/admin", channel: "telegram" })
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("internal");
  });
});

// ── Text Processing ──

describe("Text Processing", () => {
  it("KS-12: plain text → LLM title + classify → saved", async () => {
    generateTitle.mockResolvedValueOnce("AI医疗笔记");
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["AI", "医疗"],
      one_line_summary: "AI在医疗领域的笔记",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }); // health
    mockFetch.mockResolvedValueOnce({ ok: true }); // write

    const res = await POST(
      makeRequest({
        type: "text",
        content: "人工智能在医疗领域有很多应用，包括影像诊断、药物研发...",
        channel: "telegram",
      })
    );
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.title).toBe("AI医疗笔记");
    expect(json.folder).toBe("05-knowledge");
    expect(json.status).toBe("saved");
  });
});

// ── Offline Fallback ──

describe("Offline Fallback", () => {
  it("KS-13: Mac mini online → direct write → status=saved", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce({
      title: "Online Test",
      content: "Content...",
      source_type: "webpage",
    });
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["测试"],
      one_line_summary: "在线测试",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }); // health OK
    mockFetch.mockResolvedValueOnce({ ok: true }); // write OK
    recordSavedUrl.mockResolvedValueOnce({ id: "ks13-1", url: "https://example.com/online" });

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/online", channel: "telegram" })
    );
    const json = await res.json();
    expect(json.status).toBe("saved");
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("KS-14: Mac mini offline → Supabase queue → status=queued", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce({
      title: "Offline Test",
      content: "Content...",
      source_type: "webpage",
    });
    classifyContent.mockResolvedValueOnce({
      folder: "05-knowledge",
      tags: ["测试"],
      one_line_summary: "离线测试",
    });
    // Health check fails (offline)
    mockFetch.mockRejectedValueOnce(new Error("Connection refused"));
    recordSavedUrl.mockResolvedValueOnce({ id: "ks14-1", url: "https://example.com/offline" });
    enqueue.mockResolvedValueOnce({ id: "queue-123" });

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/offline", channel: "telegram" })
    );
    const json = await res.json();
    expect(json.status).toBe("queued");
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

// ── LLM Failure ──

describe("LLM Failure", () => {
  it("KS-15: LLM returns non-JSON → fallback 00-inbox → 200", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: false });
    extractContent.mockResolvedValueOnce({
      title: "LLM Fail Test",
      content: "Some content...",
      source_type: "webpage",
    });
    // classifyContent already handles LLM failure internally → returns default
    classifyContent.mockResolvedValueOnce({
      folder: "00-inbox",
      tags: [],
      one_line_summary: "LLM Fail Test",
    });
    mockFetch.mockResolvedValueOnce({ ok: true }); // health
    mockFetch.mockResolvedValueOnce({ ok: true }); // write
    recordSavedUrl.mockResolvedValueOnce({
      id: "saved-bm-1",
      url: "https://broken.com/page",
      obsidian_path: "00-inbox/broken-20260420.md",
      created_at: "2026-04-20T12:12:00.000Z",
    });

    const res = await POST(
      makeRequest({ type: "url", content: "https://example.com/llm-fail", channel: "telegram" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.folder).toBe("00-inbox");
  });
});

it("public capture auth still saves to queue when private writer is unconfigured", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", "");
  checkDuplicate.mockResolvedValue({ isDuplicate: false });
  recordSavedUrl.mockResolvedValue({ id: "synthetic-id", url: "https://example.com/synthetic" });
  enqueue.mockResolvedValue({ id: "synthetic-queue" });
  extractContent.mockResolvedValue({ title: "Synthetic", content: "Synthetic engineering content" });
  classifyContent.mockResolvedValue({ folder: "00-inbox", tags: [] });
  mockFetch.mockClear();
  const res = await POST(makeRequest({ type: "url", content: "https://example.com/synthetic", channel: "telegram" }));
  expect(res.status).toBe(200);
  const body = await res.json(); expect(body.status).toBe("queued");
  expect(body.materialization).toMatchObject({ direct_write_blocked_reason: "private_writer_unavailable", direct_write_outcome: "not_attempted" });
  expect(mockFetch).not.toHaveBeenCalled();
});
