describe("knowledge module smoke", () => {
  it("imports shared markdown and script modules without side effects", async () => {
    const [markdown, service, importer, syncQueue] = await Promise.all([
      import("../app/api/lib/knowledge/markdown.js"),
      import("../app/api/lib/services/knowledge-save.js"),
      import("../scripts/import-document.mjs"),
      import("../scripts/sync-queue.mjs"),
    ]);

    expect(typeof markdown.buildKnowledgeMarkdown).toBe("function");
    expect(typeof service.saveKnowledge).toBe("function");
    expect(importer).toBeTruthy();
    expect(syncQueue).toBeTruthy();
  });

  it("can produce a consistent frontmatter baseline for materialized notes", async () => {
    const { buildKnowledgeMarkdown } = await import("../app/api/lib/knowledge/markdown.js");

    const markdown = buildKnowledgeMarkdown({
      id: "smoke-1",
      type: "knowledge-item",
      title: "Smoke Title",
      summary: "Smoke Summary",
      content: "Smoke Body",
      tags: ["one", "two"],
      source: "https://example.com/smoke",
      saved: "2026-04-21",
      channel: "safari_clipper",
      sourceType: "webpage",
      canonicalPath: "05-knowledge/smoke-title-20260421.md",
    });

    const expectedLines = [
      "---",
      "id: smoke-1",
      'canonical_id: "smoke-1"',
      "type: knowledge-item",
      "source: https://example.com/smoke",
      "source_name: example.com",
      "saved: 2026-04-21",
      "tags: [one, two]",
      "status: unread",
      "category: knowledge",
      "channel: safari_clipper",
      "source_type: webpage",
      "canonical_path: 05-knowledge/smoke-title-20260421.md",
      "root_label: 05-knowledge",
      'corpus_state: "pending"',
      'action_state: "pending"',
      "---",
      "# Smoke Title",
      "## AI 摘要\nSmoke Summary",
      "## 原文内容\nSmoke Body",
    ];

    for (const line of expectedLines) {
      expect(markdown).toContain(line);
    }
  });
});
