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

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function makeRepo() {
  return {
    getByUrl: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    enqueue: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INBOX_TOKEN", "test-token");
});

describe("saveKnowledge service", () => {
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
    repo.getByUrl.mockResolvedValueOnce({ title: "Saved", tags: ["AI"] });

    const result = await saveKnowledge({
      type: "url",
      content: "https://example.com",
      channel: "telegram",
    }, { repo });

    expect(result.result.status).toBe("duplicate");
    expect(result.result.title).toBe("Saved");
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
    expect(repo.create).toHaveBeenCalledOnce();
    expect(repo.enqueue).not.toHaveBeenCalled();
    expect(digestGenerator).toHaveBeenCalledOnce();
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

    const result = await saveKnowledge({
      type: "text",
      content: "A long enough note to be saved into the knowledge pipeline.",
      channel: "mobile_clip",
    }, { repo, generateDigestOnSave: digestGenerator });

    expect(result.result.ok).toBe(true);
    expect(result.result.status).toBe("queued");
    expect(repo.enqueue).toHaveBeenCalledOnce();
    expect(repo.create).toHaveBeenCalledOnce();
    expect(digestGenerator).toHaveBeenCalledOnce();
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
  });
});
