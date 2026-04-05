import { extractContent, isInternalUrl } from "../knowledge/extract.js";
import { classifyContent, generateTitle } from "../knowledge/classify.js";
import { createKnowledgeRepository } from "../repositories/knowledge-supabase.js";

function sanitizeFilename(title) {
  return title
    .replace(/[/\\:*?"<>|#\[\]]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 80);
}

function buildMarkdown({ title, summary, content, tags, sourceUrl, channel }) {
  const date = new Date().toISOString().slice(0, 10);
  const frontmatter = [
    "---",
    sourceUrl ? `source: ${sourceUrl}` : null,
    `saved: ${date}`,
    `tags: [${tags.join(", ")}]`,
    "status: unread",
    "category: knowledge",
    `channel: ${channel}`,
    "---",
  ].filter(Boolean).join("\n");

  return [
    frontmatter,
    `# ${title}`,
    summary ? `## AI 摘要\n${summary}` : null,
    content ? `## 原文内容\n${content}` : null,
  ].filter(Boolean).join("\n\n") + "\n";
}

async function checkObsidianHealth() {
  try {
    const baseUrl = process.env.OBSIDIAN_WRITE_URL || "http://localhost:3000";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/obsidian-write/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function writeToObsidian(path, content) {
  const baseUrl = process.env.OBSIDIAN_WRITE_URL || "http://localhost:3000";
  const token = process.env.INBOX_TOKEN;
  const res = await fetch(`${baseUrl}/api/obsidian-write`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ path, content, mode: "replace" }),
  });
  return res.ok;
}

async function persistKnowledge({ repo, sourceUrl, title, summary, content, folder, filename, tags, channel, inputType, sourceType, obsidianPath }) {
  const markdown = buildMarkdown({ title, summary, content, tags, sourceUrl, channel });
  let status = "saved";
  const isOnline = await checkObsidianHealth();

  if (isOnline) {
    const written = await writeToObsidian(obsidianPath, markdown);
    if (!written) {
      await repo.enqueue({ sourceUrl, title, summary, content: markdown, folder, filename, tags, inputType, channel });
      status = "queued";
    }
  } else {
    await repo.enqueue({ sourceUrl, title, summary, content: markdown, folder, filename, tags, inputType, channel });
    status = "queued";
  }

  await repo.create({
    url: sourceUrl,
    title,
    tags,
    obsidianPath,
    summary,
    channel,
    content,
    sourceType,
  });

  return { status };
}

export async function saveKnowledge(payload, deps = {}) {
  const repo = deps.repo || createKnowledgeRepository();
  const digestGenerator = deps.generateDigestOnSave;
  const { type, content, channel, extracted: sharedExtracted } = payload;

  if (type === "url") {
    if (isInternalUrl(content)) {
      return { error: "Invalid URL (internal address)", statusCode: 400 };
    }

    const existingRecord = await repo.getByUrl(content);
    if (existingRecord) {
      return {
        result: {
          ok: true,
          title: existingRecord?.title || content,
          folder: "",
          tags: existingRecord?.tags || [],
          status: "duplicate",
        },
      };
    }

    let extracted;
    if (sharedExtracted?.content && sharedExtracted.content.length > 50) {
      extracted = {
        title: sharedExtracted.title || content,
        content: sharedExtracted.content,
        source_type: "webpage",
      };
    } else if (sharedExtracted?.title && sharedExtracted.title !== content) {
      extracted = await extractContent(content);
      if (extracted.source_type === "bookmark") extracted.title = sharedExtracted.title;
    } else {
      extracted = await extractContent(content);
    }

    const classification = await classifyContent({ title: extracted.title, content: extracted.content });
    const folder = extracted.source_type === "bookmark" && classification.folder !== "00-inbox"
      ? "00-inbox"
      : classification.folder;
    const tags = classification.tags;
    const summary = classification.one_line_summary;
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const filename = `${sanitizeFilename(extracted.title)}-${date}.md`;
    const obsidianPath = `${folder}/${filename}`;
    const { status } = await persistKnowledge({
      repo,
      sourceUrl: content,
      title: extracted.title,
      summary,
      content: extracted.content,
      folder,
      filename,
      tags,
      channel,
      inputType: "article",
      sourceType: extracted.source_type,
      obsidianPath,
    });

    digestGenerator?.({ url: content, title: extracted.title, summary, content: extracted.content })
      .catch((e) => console.error("[save] digest bg error:", e.message));

    return {
      result: {
        ok: true,
        title: extracted.title,
        folder,
        tags,
        status,
        obsidian_path: obsidianPath,
      },
    };
  }

  const title = await generateTitle(content);
  const classification = await classifyContent({ title, content });
  const folder = classification.folder;
  const tags = classification.tags;
  const summary = classification.one_line_summary;
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const filename = `${sanitizeFilename(title)}-${date}.md`;
  const obsidianPath = `${folder}/${filename}`;
  const { status } = await persistKnowledge({
    repo,
    sourceUrl: null,
    title,
    summary,
    content,
    folder,
    filename,
    tags,
    channel,
    inputType: "note_clip",
    sourceType: "note_clip",
    obsidianPath,
  });

  digestGenerator?.({ url: null, title, summary, content })
    .catch((e) => console.error("[save] digest bg error:", e.message));

  return {
    result: {
      ok: true,
      title,
      folder,
      tags,
      status,
      obsidian_path: obsidianPath,
    },
  };
}
