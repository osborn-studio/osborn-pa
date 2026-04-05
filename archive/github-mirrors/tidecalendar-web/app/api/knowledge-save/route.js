// app/api/knowledge-save/route.js — Knowledge Pipeline main endpoint
// POST /api/knowledge-save
// Input: { type: "url"|"text", content: string, channel: "telegram"|"wechat" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { extractContent, isInternalUrl } from "../lib/knowledge/extract.js";
import { classifyContent, generateTitle } from "../lib/knowledge/classify.js";
import { checkDuplicate, recordSavedUrl, enqueue, generateDigestOnSave } from "../lib/knowledge/supabase.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

function sanitizeFilename(title) {
  return title
    .replace(/[/\\:*?"<>|#\[\]]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 80);
}

function buildMarkdown({ title, summary, content, tags, sourceUrl, channel, folder }) {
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
  ]
    .filter(Boolean)
    .join("\n");

  const sections = [
    frontmatter,
    `# ${title}`,
    summary ? `## AI 摘要\n${summary}` : null,
    content ? `## 原文内容\n${content}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  return sections + "\n";
}

async function checkObsidianHealth() {
  try {
    const baseUrl = process.env.OBSIDIAN_WRITE_URL || "http://localhost:3000";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/obsidian-write/health`, {
      signal: ctrl.signal,
    });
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

export async function POST(request) {
  // Auth
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Parse body
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { type, content, channel } = body;

  // Validate
  if (!type || !content) {
    return NextResponse.json({ error: "type and content are required" }, { status: 400 });
  }
  if (!["url", "text"].includes(type)) {
    return NextResponse.json({ error: "type must be 'url' or 'text'" }, { status: 400 });
  }

  try {
    // ── URL flow ──
    if (type === "url") {
      // SSRF check
      if (isInternalUrl(content)) {
        return NextResponse.json({ error: "Invalid URL (internal address)" }, { status: 400 });
      }

      // Dedup check
      const { isDuplicate, existingRecord } = await checkDuplicate(content);
      if (isDuplicate) {
        return NextResponse.json({
          ok: true,
          title: existingRecord?.title || content,
          folder: "",
          tags: existingRecord?.tags || [],
          status: "duplicate",
        });
      }

      // Extract content (use pre-extracted from Chrome extension if available)
      let extracted;
      if (body.extracted?.content && body.extracted.content.length > 50) {
        extracted = {
          title: body.extracted.title || content,
          content: body.extracted.content,
          source_type: "webpage",
        };
      } else if (body.extracted?.title && body.extracted.title !== content) {
        // Clipper got title but no content — use title, mark for cron extraction
        extracted = await extractContent(content);
        if (extracted.source_type === "bookmark") {
          extracted.title = body.extracted.title;
        }
      } else {
        extracted = await extractContent(content);
      }

      // Classify
      const classification = await classifyContent({
        title: extracted.title,
        content: extracted.content,
      });

      // If extraction totally failed → bookmark to 00-inbox
      const folder =
        extracted.source_type === "bookmark" && classification.folder !== "00-inbox"
          ? "00-inbox"
          : classification.folder;
      const tags = classification.tags;
      const summary = classification.one_line_summary;

      // Build markdown
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const filename = `${sanitizeFilename(extracted.title)}-${date}.md`;
      const obsidianPath = `${folder}/${filename}`;
      const markdown = buildMarkdown({
        title: extracted.title,
        summary,
        content: extracted.content,
        tags,
        sourceUrl: content,
        channel: channel || "telegram",
        folder,
      });

      // Try writing to Obsidian (sync-first)
      let status = "saved";
      const isOnline = await checkObsidianHealth();

      if (isOnline) {
        const written = await writeToObsidian(obsidianPath, markdown);
        if (!written) {
          // Write failed → queue
          await enqueue({
            sourceUrl: content,
            title: extracted.title,
            summary,
            content: markdown,
            folder,
            filename,
            tags,
            inputType: "article",
            channel: channel || "telegram",
          });
          status = "queued";
        }
      } else {
        // Offline → queue
        await enqueue({
          sourceUrl: content,
          title: extracted.title,
          summary,
          content: markdown,
          folder,
          filename,
          tags,
          inputType: "article",
          channel: channel || "telegram",
        });
        status = "queued";
      }

      // Record saved URL (with full content for reader)
      await recordSavedUrl({
        url: content,
        title: extracted.title,
        tags,
        obsidianPath,
        summary,
        channel: channel || "telegram",
        content: extracted.content,
        sourceType: extracted.source_type,
      });

      // Auto-generate digest in background (don't block save)
      generateDigestOnSave({ url: content, title: extracted.title, summary, content: extracted.content }).catch(e => console.error("[save] digest bg error:", e.message));

      return NextResponse.json({
        ok: true,
        title: extracted.title,
        folder,
        tags,
        status,
        obsidian_path: obsidianPath,
      });
    }

    // ── Text flow ──
    if (type === "text") {
      const title = await generateTitle(content);
      const classification = await classifyContent({ title, content });

      const folder = classification.folder;
      const tags = classification.tags;
      const summary = classification.one_line_summary;

      const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const filename = `${sanitizeFilename(title)}-${date}.md`;
      const obsidianPath = `${folder}/${filename}`;
      const markdown = buildMarkdown({
        title,
        summary,
        content,
        tags,
        sourceUrl: null,
        channel: channel || "telegram",
        folder,
      });

      let status = "saved";
      const isOnline = await checkObsidianHealth();

      if (isOnline) {
        const written = await writeToObsidian(obsidianPath, markdown);
        if (!written) {
          await enqueue({
            title,
            summary,
            content: markdown,
            folder,
            filename,
            tags,
            inputType: "note_clip",
            channel: channel || "telegram",
          });
          status = "queued";
        }
      } else {
        await enqueue({
          title,
          summary,
          content: markdown,
          folder,
          filename,
          tags,
          inputType: "note_clip",
          channel: channel || "telegram",
        });
        status = "queued";
      }

      // Record for listing/dedup
      await recordSavedUrl({
        url: null,
        title,
        tags,
        obsidianPath,
        summary,
        channel: channel || "telegram",
        content,
        sourceType: "note_clip",
      });

      // Auto-generate digest in background
      generateDigestOnSave({ url: null, title, summary, content }).catch(e => console.error("[save] digest bg error:", e.message));

      return NextResponse.json({
        ok: true,
        title,
        folder,
        tags,
        status,
        obsidian_path: obsidianPath,
      });
    }
  } catch (err) {
    console.error("[knowledge-save]", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
