import { buildKnowledgeMarkdown } from "../app/api/lib/knowledge/markdown.js";

describe("knowledge markdown builder", () => {
  it("builds additive llm-wiki-friendly frontmatter while keeping legacy fields", () => {
    const markdown = buildKnowledgeMarkdown({
      id: "clip-123",
      type: "knowledge-item",
      title: "Example Title",
      summary: "One line summary",
      content: "Body content",
      tags: ["AI", "Research"],
      source: "https://example.com/article",
      saved: "2026-04-20",
      channel: "safari_clipper",
      sourceType: "webpage",
      canonicalPath: "05-knowledge/example-title-20260420.md",
    });

    expect(markdown).toContain("id: clip-123");
    expect(markdown).toContain("type: knowledge-item");
    expect(markdown).toContain("source: https://example.com/article");
    expect(markdown).toContain("source_name: example.com");
    expect(markdown).toContain("saved: 2026-04-20");
    expect(markdown).toContain("tags: [AI, Research]");
    expect(markdown).toContain("status: unread");
    expect(markdown).toContain("category: knowledge");
    expect(markdown).toContain("channel: safari_clipper");
    expect(markdown).toContain("source_type: webpage");
    expect(markdown).toContain("canonical_path: 05-knowledge/example-title-20260420.md");
    expect(markdown).toContain("root_label: 05-knowledge");
    expect(markdown).toContain("# Example Title");
    expect(markdown).toContain("## AI 摘要\nOne line summary");
    expect(markdown).toContain("## 原文内容\nBody content");
  });

  it("preserves local provenance for imported documents", () => {
    const markdown = buildKnowledgeMarkdown({
      id: "doc-123",
      type: "document-import",
      title: "Imported File",
      content: "Document body",
      tags: [],
      source: "file://Imported-File.pdf",
      sourcePath: "/Users/gilbertchen/Documents/file.pdf",
      sourceName: "Imported-File.pdf",
      saved: "2026-04-20",
      channel: "wechat",
      sourceType: "pdf",
      canonicalPath: "05-knowledge/imported-file-20260420.md",
    });

    expect(markdown).toContain("type: document-import");
    expect(markdown).toContain("source: file://Imported-File.pdf");
    expect(markdown).toContain("source_path: /Users/gilbertchen/Documents/file.pdf");
    expect(markdown).toContain("source_name: Imported-File.pdf");
    expect(markdown).toContain("source_type: pdf");
  });
});
