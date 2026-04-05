// __tests__/knowledge-extract.test.js — Content extraction tests (EX-01 to EX-08)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractContent,
  isYouTubeUrl,
  isWeChatArticle,
  isTwitterUrl,
} from "../app/api/lib/knowledge/extract.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");
const sampleHtml = readFileSync(resolve(FIXTURES, "sample-article.html"), "utf-8");
const jinaMarkdown = readFileSync(resolve(FIXTURES, "jina-response.md"), "utf-8");

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Mock youtube-captions-scraper
vi.mock("youtube-captions-scraper", () => ({
  getSubtitles: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("URL type detection", () => {
  it("detects YouTube URLs", () => {
    expect(isYouTubeUrl("https://www.youtube.com/watch?v=abc123")).toBe(true);
    expect(isYouTubeUrl("https://youtu.be/abc123")).toBe(true);
    expect(isYouTubeUrl("https://m.youtube.com/watch?v=abc")).toBe(true);
    expect(isYouTubeUrl("https://example.com")).toBe(false);
  });

  it("detects Twitter/X.com URLs", () => {
    expect(isTwitterUrl("https://x.com/elonmusk/status/123456789")).toBe(true);
    expect(isTwitterUrl("https://twitter.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://www.x.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://mobile.twitter.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://t.co/abc123")).toBe(true);
    expect(isTwitterUrl("https://fxtwitter.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://vxtwitter.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://fixupx.com/user/status/123")).toBe(true);
    expect(isTwitterUrl("https://example.com")).toBe(false);
  });

  it("detects WeChat article URLs", () => {
    expect(isWeChatArticle("https://mp.weixin.qq.com/s/abc123")).toBe(true);
    expect(isWeChatArticle("https://example.com")).toBe(false);
  });
});

describe("Readability extraction", () => {
  it("EX-01: extracts title and body from normal HTML", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => sampleHtml,
    });

    const result = await extractContent("https://example.com/article");
    expect(result.title).toContain("AI");
    expect(result.content).toBeTruthy();
    expect(result.content.length).toBeGreaterThan(50);
    expect(result.source_type).toBe("webpage");
  });

  it("EX-02: returns bookmark on fetch timeout", async () => {
    mockFetch.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));

    const result = await extractContent("https://slow-site.com/article");
    expect(result.source_type).toBe("bookmark");
    expect(result.content).toBe("");
  });

  it("EX-03: returns bookmark on empty content", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => "<html><body></body></html>",
    });
    // Also mock JINA fallback failure
    mockFetch.mockResolvedValueOnce({ ok: false });

    const result = await extractContent("https://example.com/empty");
    expect(result.source_type).toBe("bookmark");
  });
});

describe("JINA Reader", () => {
  it("EX-04: falls back to JINA when Readability fails", async () => {
    // Readability fetch fails
    mockFetch.mockResolvedValueOnce({ ok: false });
    // JINA succeeds
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => jinaMarkdown,
    });

    const result = await extractContent("https://example.com/tricky");
    expect(result.title).toBeTruthy();
    expect(result.content).toBeTruthy();
    expect(result.source_type).toBe("webpage");
  });

  it("EX-05: returns bookmark when both Readability and JINA fail", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false }); // Readability
    mockFetch.mockRejectedValueOnce(new Error("timeout")); // JINA

    const result = await extractContent("https://example.com/broken");
    expect(result.source_type).toBe("bookmark");
  });
});

describe("YouTube", () => {
  it("EX-06: extracts captions", async () => {
    const { getSubtitles } = await import("youtube-captions-scraper");
    getSubtitles.mockResolvedValueOnce([
      { text: "大家好" },
      { text: "今天讨论AI" },
    ]);

    const result = await extractContent("https://www.youtube.com/watch?v=test123");
    expect(result.source_type).toBe("youtube");
    expect(result.content).toContain("大家好");
  });

  it("EX-07: returns bookmark when no captions", async () => {
    const { getSubtitles } = await import("youtube-captions-scraper");
    getSubtitles.mockRejectedValue(new Error("No captions"));

    const result = await extractContent("https://www.youtube.com/watch?v=nocap");
    expect(result.source_type).toBe("bookmark");
  });
});

describe("Twitter/X.com", () => {
  // Helper: mock a successful tweet response from first API provider
  function mockTweetSuccess(tweetData) {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      headers: new Map([["content-type", "application/json"]]),
      json: async () => ({ tweet: tweetData }),
    });
  }

  // Helper: mock all 3 API providers failing
  function mockAllProvidersFail() {
    for (let i = 0; i < 3; i++) {
      mockFetch.mockResolvedValueOnce({ ok: false });
    }
  }

  it("EX-09: extracts tweet via FxTwitter API", async () => {
    mockTweetSuccess({
      text: "This is a test tweet about AI",
      author: { name: "Elon Musk", screen_name: "elonmusk" },
      created_at: "2026-04-01T12:00:00Z",
      likes: 1000,
      retweets: 200,
      replies: 50,
      media: { photos: [], videos: [] },
    });

    const result = await extractContent("https://x.com/elonmusk/status/123456789");
    expect(result.source_type).toBe("twitter");
    expect(result.title).toContain("Elon Musk");
    expect(result.content).toContain("test tweet about AI");
    expect(result.content).toContain("@elonmusk");
  });

  it("EX-10: extracts tweet with video", async () => {
    mockTweetSuccess({
      text: "Check out this video",
      author: { name: "User", screen_name: "user1" },
      media: {
        videos: [{ url: "https://video.twimg.com/abc.mp4", duration: 30 }],
        photos: [],
      },
    });

    const result = await extractContent("https://twitter.com/user1/status/999");
    expect(result.source_type).toBe("twitter");
    expect(result.content).toContain("🎬 视频");
    expect(result.content).toContain("30s");
  });

  it("EX-11: follows t.co redirect then extracts", async () => {
    // First call: t.co redirect follow
    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: "https://x.com/user/status/777",
    });
    // Second call: first API provider succeeds
    mockTweetSuccess({
      text: "Redirected tweet",
      author: { name: "User", screen_name: "user" },
      media: {},
    });

    const result = await extractContent("https://t.co/abc123");
    expect(result.source_type).toBe("twitter");
    expect(result.content).toContain("Redirected tweet");
  });

  it("EX-12: returns twitter bookmark when all APIs fail", async () => {
    mockAllProvidersFail();

    const result = await extractContent("https://x.com/user/status/404");
    // Now returns "twitter" with minimal info instead of "bookmark"
    expect(result.source_type).toBe("twitter");
    expect(result.title).toContain("@user");
    expect(result.content).toContain("推文链接");
  });

  it("EX-13: non-tweet X.com URL returns bookmark", async () => {
    // Profile URL (no /status/) — extractTwitterContent returns null
    const result = await extractContent("https://x.com/elonmusk");
    expect(result.source_type).toBe("bookmark");
  });
});

describe("Content truncation", () => {
  it("EX-08: truncates content exceeding 50KB", async () => {
    const longContent = "这是一段很长的文字。".repeat(10000); // ~60KB+
    const longHtml = `<html><head><title>Long</title></head><body><article><p>${longContent}</p></article></body></html>`;
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => longHtml,
    });

    const result = await extractContent("https://example.com/long");
    const bytes = Buffer.byteLength(result.content, "utf-8");
    // Should be around 50KB + truncation notice
    expect(bytes).toBeLessThanOrEqual(55 * 1024);
  });
});
