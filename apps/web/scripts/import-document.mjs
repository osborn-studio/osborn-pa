#!/usr/bin/env node
// import-document.mjs — Import document files (PDF/Word/Excel/PPT) into knowledge base
// RETIRED: refuses with KNOWLEDGE_LEGACY_WRITER_RETIRED (see main()); kept for reference.
// Runs on Mac mini (same as extract-article.mjs)
// Usage: node scripts/import-document.mjs <file-path>
//
// Does:
// 1. Parse document (PDF/DOCX/XLSX/PPTX) to text
// 2. AI classify (folder + tags + summary)
// 3. Save to Supabase saved_urls
// 4. Save to Obsidian vault
// 5. Auto-generate AI digest

import { createClient } from "@supabase/supabase-js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, basename, extname } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildKnowledgeMarkdown } from "../app/api/lib/knowledge/markdown.js";

let _envLoaded = false;

function loadScriptEnv() {
  if (_envLoaded) return;
  for (const envFile of [".env.local", ".env.prod"]) {
    const p = new URL(`../${envFile}`, import.meta.url).pathname;
    if (existsSync(p)) {
      for (const line of readFileSync(p, "utf-8").split("\n")) {
        const m = line.match(/^([A-Z_]+)="?([^"]*)"?/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/\\n$/, "");
      }
    }
  }
  _envLoaded = true;
}

function getVaultRoot() {
  loadScriptEnv();
  return process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME, "obsidian-vault");
}

function getSupabaseClient() {
  loadScriptEnv();
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY are required");
  }
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);
}

function getOpenAiKey() {
  loadScriptEnv();
  return process.env.OPENAI_API_KEY;
}

const MIME_MAP = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

// ── Document Parsing ──

async function parseDocument(buffer, ext) {
  switch (ext) {
    case ".pdf": {
      const pdfParse = (await import("pdf-parse")).default;
      const data = await pdfParse(buffer);
      return data.text || "";
    }
    case ".doc":
    case ".docx": {
      const mammoth = (await import("mammoth")).default;
      const result = await mammoth.extractRawText({ buffer });
      return result.value || "";
    }
    case ".xls":
    case ".xlsx": {
      const XLSX = (await import("xlsx")).default;
      const wb = XLSX.read(buffer, { type: "buffer" });
      return wb.SheetNames.map(name => {
        const csv = XLSX.utils.sheet_to_csv(wb.Sheets[name]);
        return csv.trim() ? `## ${name}\n\n${csv}` : "";
      }).filter(Boolean).join("\n\n");
    }
    case ".ppt":
    case ".pptx": {
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(buffer);
      const slides = Object.keys(zip.files)
        .filter(f => f.match(/^ppt\/slides\/slide\d+\.xml$/))
        .sort((a, b) => parseInt(a.match(/\d+/)?.[0]) - parseInt(b.match(/\d+/)?.[0]));
      const parts = [];
      for (const sf of slides) {
        const xml = await zip.files[sf].async("text");
        const texts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(m => m[1].trim()).filter(Boolean);
        if (texts.length) parts.push(`## Slide ${sf.match(/\d+/)?.[0]}\n\n${texts.join("\n")}`);
      }
      return parts.join("\n\n");
    }
    default:
      throw new Error(`Unsupported extension: ${ext}`);
  }
}

// ── LLM Classification ──

async function classify(title, content) {
  const OPENAI_KEY = getOpenAiKey();
  if (!OPENAI_KEY) return { folder: "00-inbox", tags: [], summary: "" };
  const truncated = content.slice(0, 4000);
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENAI_KEY}` },
      body: JSON.stringify({
        model: "gpt-4o-mini", max_tokens: 256, temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `Classify this document. Output JSON: {"folder":"05-knowledge","tags":["tag1","tag2","tag3"],"summary":"一句话摘要（中文，30字内）"}. folder: 05-knowledge (default), 03-projects/humaner, 00-inbox.` },
          { role: "user", content: `标题: ${title}\n\n${truncated}` },
        ],
      }),
    });
    if (!res.ok) throw new Error(`${res.status}`);
    const r = await res.json();
    return JSON.parse(r.choices[0].message.content);
  } catch (e) {
    console.error("  Classification failed:", e.message);
    return { folder: "00-inbox", tags: [], summary: "" };
  }
}

// ── Main ──

async function main() {
  // Retired (knowledge loop item 6): this script wrote saved_urls directly, outside the
  // canonical capture path, which the legacy write fence refuses. Capture via /api/knowledge-save.
  console.error(JSON.stringify({ ok: false, code: "KNOWLEDGE_LEGACY_WRITER_RETIRED", use: "/api/knowledge-save" }));
  process.exitCode = 2;
  return;
  // eslint-disable-next-line no-unreachable
  loadScriptEnv();
  const VAULT = getVaultRoot();
  const sb = getSupabaseClient();
  const OPENAI_KEY = getOpenAiKey();
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: node scripts/import-document.mjs <file-path>");
    console.error("Supported: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX");
    process.exit(1);
  }

  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    console.error(`File not found: ${absPath}`);
    process.exit(1);
  }

  const ext = extname(absPath).toLowerCase();
  const mimeType = MIME_MAP[ext];
  if (!mimeType) {
    console.error(`Unsupported file type: ${ext}`);
    console.error("Supported: .pdf .doc .docx .xls .xlsx .ppt .pptx");
    process.exit(1);
  }

  const filename = basename(absPath);
  const title = filename.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");

  console.log(`📄 Importing: ${filename}`);
  console.log(`   Type: ${ext.slice(1).toUpperCase()}`);

  // 1. Read & parse
  const buffer = await readFile(absPath);
  console.log(`   Size: ${(buffer.length / 1024).toFixed(1)} KB`);

  const content = await parseDocument(buffer, ext);
  if (!content || content.length < 10) {
    console.error("❌ Error: Document is empty or could not be parsed");
    process.exit(1);
  }
  console.log(`   Extracted: ${content.length} chars`);

  // 2. Classify
  console.log("   Classifying...");
  const { folder, tags, summary } = await classify(title, content);
  console.log(`   Folder: ${folder}`);
  console.log(`   Tags: ${tags.join(", ")}`);

  // 3. Build markdown
  const date = new Date().toISOString().slice(0, 10);
  const safeName = title.replace(/[/\\:*?"<>|#[\]]/g, "").replace(/\s+/g, "-").slice(0, 80);
  const mdFilename = `${safeName}-${date.replace(/-/g, "")}.md`;
  const obsidianPath = `${folder}/${mdFilename}`;

  const pseudoUrl = `file://${safeName}-${Date.now()}`;

  const { data: savedRecord, error } = await sb.from("saved_urls").insert({
    url: pseudoUrl,
    title,
    tags: tags || [],
    obsidian_path: obsidianPath,
    summary: summary || null,
    channel: "wechat",
    content: content.slice(0, 50000),
    source_type: ext.slice(1),
  }).select("id, created_at").single();
  if (error && !error.message?.includes("duplicate")) {
    console.error("   Supabase error:", error.message);
  } else {
    console.log("   Supabase: ✓");
  }

  const markdown = buildKnowledgeMarkdown({
    id: savedRecord?.id || null,
    type: "document-import",
    title,
    summary,
    content: content.slice(0, 50000),
    tags,
    source: `file://${filename}`,
    sourcePath: absPath,
    sourceName: filename,
    saved: date,
    channel: "wechat",
    sourceType: ext.slice(1),
    canonicalPath: obsidianPath,
  });

  // 4. Save to Obsidian
  const vaultPath = resolve(VAULT, obsidianPath);
  await mkdir(resolve(VAULT, folder), { recursive: true });
  await writeFile(vaultPath, markdown, "utf-8");
  console.log(`   Obsidian: ${obsidianPath}`);

  // 6. Generate digest (background)
  if (OPENAI_KEY) {
    console.log("   Generating digest...");
    try {
      const isCn = (content.match(/[\u4e00-\u9fff]/g) || []).length / (content.replace(/\s/g, "").length || 1) > 0.15;
      const prompt = isCn
        ? `严格JSON输出：{"oneLiner":"一句话概括（30-40字）","keyPoints":["要点1","要点2","要点3"],"outline":["段落1","段落2"],"takeaway":"收获"}`
        : `Output JSON: {"oneLiner":"EN summary","oneLinerCn":"中文概括","keyPoints":["EN 1","EN 2"],"keyPointsCn":["中文1","中文2"],"outline":["EN sec1"],"outlineCn":["中文1"],"takeaway":"EN gain","takeawayCn":"中文收获"}`;

      const dRes = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENAI_KEY}` },
        body: JSON.stringify({
          model: "gpt-4o-mini", max_tokens: 1024, temperature: 0.3,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: `标题: ${title}\n\n${content.slice(0, 8000)}` },
          ],
        }),
      });
      if (dRes.ok) {
        const dr = await dRes.json();
        const digest = JSON.parse(dr.choices[0].message.content);
        digest.lang = isCn ? "zh" : "en";
        digest.charCount = content.replace(/\s/g, "").length;
        digest.readMinutes = Math.max(1, Math.round(digest.charCount / (isCn ? 400 : 1000)));
        await sb.from("saved_urls").update({ digest }).eq("url", pseudoUrl);
        console.log("   Digest: ✓");
      }
    } catch (e) {
      console.error("   Digest failed:", e.message);
    }
  }

  console.log(`\n✅ Saved: ${title}`);
  console.log(`   📂 ${folder} | 🏷️ ${tags.join(", ")}`);
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch(e => { console.error("❌ Error:", e.message); process.exit(1); });
}
