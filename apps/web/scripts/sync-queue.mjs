#!/usr/bin/env node
// Standalone queue sync — runs every 5 minutes on Mac mini
// 1. Sync pending articles from Supabase queue → Obsidian vault
// 2. Extract content for wechat-pending articles
// 3. Download images for articles missing them → upload to Supabase Storage
//
// Usage: node scripts/sync-queue.mjs
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (reads from .env.local)

import { createClient } from "@supabase/supabase-js";
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import dns from "node:dns";
import { fileURLToPath } from "node:url";
import { resolveLegacyVaultFile } from "../lib/local/legacy-vault-path.js";
import { legacyKnowledgeConsumerState, assertLegacyKnowledgeConsumerActive } from "../lib/local/legacy-knowledge-consumer-policy.js";
import { DEFAULT_TIMEZONE, shiftedDateISO } from "../lib/i18n/timezone.js";
import { buildKnowledgeMarkdown } from "../app/api/lib/knowledge/markdown.js";
import {
  buildGoalNote,
  buildScheduleNote,
  buildKnowledgeNote,
  shouldRewriteNote,
} from "../lib/local/materializers.js";
import {
  loadManifest,
  saveManifest,
  contentHash,
  upsertItem,
} from "../lib/local/vault-manifest.js";

dns.setDefaultResultOrder("ipv4first");

let _envLoaded = false;
let _ctx = null;

function loadScriptEnv() {
  if (_envLoaded) return;
  const envPath = new URL("../.env.local", import.meta.url).pathname;
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, "utf-8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  _envLoaded = true;
}

function getVaultContext() {
  loadScriptEnv();
  // Vault path default — Local-First v0.2.0 ADR-016: ~/Documents/osborn-vault.
  // OBSIDIAN_VAULT_PATH still wins when set so legacy Mac mini deployments
  // can keep ~/obsidian-vault for the migration window.
  const VAULT = process.env.OBSIDIAN_VAULT_PATH
    || resolve(process.env.HOME || "~", "Documents", "osborn-vault");
  // 2026-05-16 (design doc 29) — optional dedicated Knowledge vault.
  // When set, materializeKnowledge() + the backfill script route
  // Knowledge articles into this vault (no `05-knowledge/` prefix).
  // Goals + schedule keep using VAULT regardless.
  const KNOWLEDGE_VAULT = process.env.KNOWLEDGE_VAULT_PATH || null;
  return { VAULT, KNOWLEDGE_VAULT };
}

function getContext() {
  if (_ctx) return _ctx;
  const { VAULT, KNOWLEDGE_VAULT } = getVaultContext();
  const SB_URL = process.env.SUPABASE_URL;
  // Server-only worker: prefer the service key so storage uploads and
  // RLS-protected tables keep working with new-style (non-JWT) API keys.
  const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!SB_URL || !SB_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) are required");
  }
  _ctx = {
    VAULT,
    KNOWLEDGE_VAULT,
    ATTACH_DIR: resolve(VAULT, "_attachments"),
    SB_URL,
    SB_KEY,
    sb: createClient(SB_URL, SB_KEY),
  };
  return _ctx;
}

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// ── 1. Sync queue → vault ──
async function syncQueue() {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const { sb, VAULT } = getContext();
  const { data: items, error } = await sb
    .from("articles_queue")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(20);

  if (error) { console.error("Fetch error:", error.message); return; }
  if (!items?.length) return;

  console.log(`Found ${items.length} pending article(s)`);
  await sb.from("articles_queue").update({ status: "processing" }).in("id", items.map(i => i.id));

  let synced = 0;
  for (const item of items) {
    try {
      const filePath = resolveLegacyVaultFile(VAULT, item.folder, item.filename);
      const dir = dirname(filePath);
      if (!existsSync(dir)) await mkdir(dir, { recursive: true });
      await writeFile(filePath, item.content, "utf-8");
      await sb.from("articles_queue").update({ status: "synced", synced_at: new Date().toISOString() }).eq("id", item.id);
      synced++;
      console.log(`  ✓ ${item.folder}/${item.filename}`);
    } catch (err) {
      console.error(`  ✗ ${item.filename}: ${err.message}`);
      await sb.from("articles_queue").update({ status: "failed" }).eq("id", item.id);
    }
  }
  if (synced) console.log(`Synced ${synced}/${items.length}`);
}

// ── 2. Extract wechat-pending articles ──
async function extractPending({ extract = fetchAndExtract, images = processImages } = {}) {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const { sb, VAULT } = getContext();
  const { data: pending } = await sb
    .from("saved_urls")
    .select("id, url, title, source_type")
    .eq("source_type", "wechat-pending")
    .limit(5);

  if (!pending?.length) return;
  console.log(`Found ${pending.length} wechat-pending article(s)`);

  for (const article of pending) {
    if (!article.url) continue;
    console.log(`  Extracting: ${article.url.slice(0, 60)}...`);
    try {
      const result = await extract(article.url);
      if (result) {
        // Download + upload images
        const articleId = createHash("md5").update(article.url).digest("hex").slice(0, 12);
        const contentWithImages = await images(result.content, articleId);

        await sb.from("saved_urls").update({
          title: result.title,
          content: contentWithImages,
          source_type: "wechat",
        }).eq("id", article.id);

        // A local path/write failure must not relabel already extracted cloud
        // content as a bookmark. Cloud extraction and local materialization are
        // distinct outcomes even while this legacy consumer is still active.
        try {
          // Update Obsidian vault file
          const { data: record } = await sb.from("saved_urls").select("id, obsidian_path, tags, channel, summary, source_type, created_at").eq("id", article.id).single();
          if (record?.obsidian_path) {
            const md = buildVaultMarkdown({
              id: record.id,
              url: article.url,
              title: result.title,
              summary: record.summary || "",
              content: contentWithImages,
              tags: record.tags,
              channel: record.channel,
              sourceType: record.source_type,
              obsidianPath: record.obsidian_path,
              createdAt: record.created_at,
            });
            const filePath = resolveLegacyVaultFile(VAULT, record.obsidian_path);
            if (!existsSync(dirname(filePath))) await mkdir(dirname(filePath), { recursive: true });
            await writeFile(filePath, md, "utf-8");
          }
        } catch (error) {
          console.warn("[sync-queue] extracted article not materialized", error.code || "VAULT_WRITE_FAILED");
        }
        console.log(`  ✓ ${result.title.slice(0, 50)}`);
      } else {
        await sb.from("saved_urls").update({ source_type: "bookmark" }).eq("id", article.id);
        console.log(`  ✗ Extraction failed → bookmark`);
      }
    } catch (err) {
      console.error(`  ✗ ${err.message}`);
      await sb.from("saved_urls").update({ source_type: "bookmark" }).eq("id", article.id);
    }
  }
}

// ── 3. Auto-fix articles with broken images (mmbiz URLs not replaced) ──
async function fixBrokenImages() {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const { sb } = getContext();
  // Find articles with WeChat image URLs still in content
  const { data: articles } = await sb
    .from("saved_urls")
    .select("id, url, content, source_type")
    .like("content", "%mmbiz.qpic.cn%")
    .limit(3);

  if (!articles?.length) return;
  console.log(`Found ${articles.length} article(s) with unprocessed images`);

  for (const article of articles) {
    const articleId = createHash("md5").update(article.url || article.id).digest("hex").slice(0, 12);
    console.log(`  Fixing images: ${(article.url || article.id).slice(0, 50)}...`);

    const fixed = await processImages(article.content, articleId);
    if (fixed !== article.content) {
      await sb.from("saved_urls").update({ content: fixed }).eq("id", article.id);
      console.log(`  ✓ Images fixed`);
    }
  }
}

// ── Helpers ──

async function fetchAndExtract(url) {
  try {
    // Use Playwright headless browser for full JS rendering
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setExtraHTTPHeaders({ "Accept-Language": "zh-CN,zh;q=0.9", "Referer": "https://mp.weixin.qq.com/" });
    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    await page.waitForTimeout(2000);
    // Slow scroll — load ALL lazy images (supports 20+ images, long articles)
    await page.evaluate(() => {
      return new Promise((resolve) => {
        let h = 0; const d = 300;
        const t = setInterval(() => { window.scrollBy(0, d); h += d; if (h >= document.body.scrollHeight) { clearInterval(t); setTimeout(() => { window.scrollTo(0,0); resolve(); }, 1000); } }, 150);
        setTimeout(() => { clearInterval(t); window.scrollTo(0,0); resolve(); }, 20000);
      });
    });
    await page.waitForTimeout(2000);
    // Fix ALL lazy-loaded images
    await page.evaluate(() => {
      document.querySelectorAll("img[data-src]").forEach(i => { if (!i.src || i.src.startsWith("data:")) i.src = i.getAttribute("data-src"); });
      document.querySelectorAll("[data-src]").forEach(el => {
        const s = el.getAttribute("data-src");
        if (s && s.includes("mmbiz") && el.tagName !== "IMG") { const img = document.createElement("img"); img.src = s; el.appendChild(img); }
      });
    });
    const html = await page.content();
    await browser.close();

    if (html.includes("环境异常")) return null;
    if (html.length < 500) return null;

    const { JSDOM } = await import("jsdom");
    const { Readability } = await import("@mozilla/readability");

    // Step 1: Extract code blocks from original HTML
    const origDom = new JSDOM(html);
    const codeBlocks = [];
    origDom.window.document.querySelectorAll("code[data-raw-code]").forEach((code) => {
      const raw = code.getAttribute("data-raw-code")
        .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      if (raw.length > 20) codeBlocks.push(raw);
    });
    origDom.window.document.querySelectorAll("code").forEach((code) => {
      if (code.getAttribute("data-raw-code")) return;
      if (code.querySelector("br") || code.textContent.length > 60) {
        const text = innerTextWithBr(code);
        if (text.trim().length > 20) codeBlocks.push(text);
      }
    });

    // Step 2: Readability on a fresh copy
    const dom2 = new JSDOM(html, { url });
    dom2.window.document.querySelectorAll("img[data-src]").forEach((img) => {
      if (!img.getAttribute("src") || img.src.startsWith("data:")) {
        img.setAttribute("src", img.getAttribute("data-src"));
      }
    });
    const article = new Readability(dom2.window.document).parse();
    if (!article?.content) return null;

    // Step 3: Convert to Markdown
    const contentDom = new JSDOM(article.content);
    let md = domToMd(contentDom.window.document.body);

    // Step 4: Fix broken code blocks using extracted originals
    let cbIdx = 0;
    md = md.replace(/```\n?([\s\S]*?)```/g, (match, block) => {
      if (block.split('\n').length > 3) return match;
      const blockFlat = block.replace(/\u00a0/g, ' ').replace(/\n/g, '').replace(/ /g, '').trim();
      if (blockFlat.length < 30) return match;
      let bestIdx = -1, bestScore = 0;
      for (let i = 0; i < codeBlocks.length; i++) {
        const origFlat = codeBlocks[i].replace(/\n/g, '').replace(/ /g, '').trim();
        const minLen = Math.min(origFlat.length, blockFlat.length, 40);
        let score = 0;
        for (let j = 0; j < minLen; j++) { if (origFlat[j] === blockFlat[j]) score++; }
        if (score > bestScore && score > 8) { bestScore = score; bestIdx = i; }
      }
      if (bestIdx >= 0) {
        const fixed = codeBlocks.splice(bestIdx, 1)[0];
        return '```\n' + fixed.trim() + '\n```';
      }
      return match;
    });

    // Step 5: Smart line-break insertion for remaining broken blocks
    md = md.replace(/```\n?([\s\S]*?)```/g, (match, block) => {
      if (block.split('\n').length > 3 || block.length < 80) return match;
      let c = block.replace(/\u00a0/g, ' ');
      c = c.replace(/(#{1,4} )/g, '\n$1');
      c = c.replace(/(?<=[^\n])(- )/g, '\n$1');
      c = c.replace(/(?<=[^\n])(\d+\. )/g, '\n$1');
      c = c.replace(/([\u2502\u2514\u251c])/g, '\n$1');
      c = c.replace(/((?:openclaw|clawhub|cd |git |npm |curl ) )/g, '\n$1');
      c = c.replace(/(\{)/g, '\n$1');
      c = c.replace(/(\})/g, '\n$1');
      c = c.replace(/("[\w]+":)/g, '\n  $1');
      c = c.replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
      return '```\n' + c + '\n```';
    });

    return { title: article.title, content: md };
  } catch {
    return null;
  }
}

// Helper: extract text with <br> → \n
function innerTextWithBr(node) {
  let r = "";
  for (const c of node.childNodes) {
    if (c.nodeType === 3) r += c.textContent;
    else if (c.nodeType === 1) {
      if (c.tagName === "BR") r += "\n";
      else r += innerTextWithBr(c);
    }
  }
  return r;
}

function domToMd(node) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1) return "";
  const tag = node.tagName?.toLowerCase();
  const kids = () => Array.from(node.childNodes).map(domToMd).join("");
  switch (tag) {
    case "h1": return `\n# ${kids().trim()}\n\n`;
    case "h2": return `\n## ${kids().trim()}\n\n`;
    case "h3": return `\n### ${kids().trim()}\n\n`;
    case "h4": return `\n#### ${kids().trim()}\n\n`;
    case "p": return `${kids().trim()}\n\n`;
    case "br": return "\n";
    case "strong": case "b": return `**${kids().trim()}**`;
    case "em": case "i": return `*${kids().trim()}*`;
    case "a": { const h = node.getAttribute("href") || ""; const t = kids().trim(); return h && !h.startsWith("javascript:") ? `[${t}](${h})` : t; }
    case "img": { const s = node.getAttribute("data-src") || node.getAttribute("src") || ""; return s && !s.startsWith("data:") ? `![](${s})\n\n` : ""; }
    case "ul": return "\n" + Array.from(node.children).map(li => `- ${domToMd(li).trim()}`).join("\n") + "\n\n";
    case "ol": return "\n" + Array.from(node.children).map((li, i) => `${i + 1}. ${domToMd(li).trim()}`).join("\n") + "\n\n";
    case "li": return kids();
    case "blockquote": return `\n> ${kids().trim()}\n\n`;
    case "pre": return `\n\`\`\`\n${node.textContent.trim()}\n\`\`\`\n\n`;
    case "hr": return "\n---\n\n";
    case "script": case "style": case "noscript": return "";
    default: return kids();
  }
}

async function processImages(markdown, articleId) {
  const { ATTACH_DIR, SB_URL, sb } = getContext();
  const imgRegex = /!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g;
  const images = [...markdown.matchAll(imgRegex)];
  if (!images.length) return markdown;

  const imgDir = resolve(ATTACH_DIR, articleId);
  if (!existsSync(imgDir)) await mkdir(imgDir, { recursive: true });

  let result = markdown;
  let count = 0;

  for (const [, , url] of images) {
    // Skip already-processed Supabase URLs
    if (url.includes("supabase.co/storage")) continue;

    try {
      const hash = createHash("md5").update(url).digest("hex").slice(0, 8);
      const urlExt = url.match(/wx_fmt=(\w+)/)?.[1] || url.match(/\.(\w{3,4})(?:\?|$)/)?.[1] || "jpg";
      const ext = { png: ".png", gif: ".gif", webp: ".webp", jpeg: ".jpg", jpg: ".jpg" }[urlExt] || ".jpg";
      const filename = `img-${hash}${ext}`;
      const filePath = resolve(imgDir, filename);

      // Download
      execFileSync("curl", [
        "-sL", "--max-time", "10", "-o", filePath,
        "-H", "Referer: https://mp.weixin.qq.com/",
        "-H", `User-Agent: ${UA}`,
        url,
      ], { maxBuffer: 5 * 1024 * 1024 });

      // Check file is valid (not empty or error page)
      const stat = readFileSync(filePath);
      if (stat.length < 100) continue;

      // Upload to Supabase Storage; only rewrite the URL on real success
      // so a failed upload never produces a broken public link.
      const storagePath = `${articleId}/${filename}`;
      const mimeType = ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : ext === ".webp" ? "image/webp" : "image/jpeg";
      const { error: uploadError } = await sb.storage
        .from("article-images")
        .upload(storagePath, stat, { contentType: mimeType });
      if (uploadError && !/already exists|duplicate/i.test(uploadError.message || "")) {
        console.log(`  ⚠ Image upload failed: ${storagePath} (${uploadError.message})`);
        continue;
      }

      const publicUrl = `${SB_URL}/storage/v1/object/public/article-images/${storagePath}`;
      result = result.replaceAll(url, publicUrl);
      count++;
    } catch {}
  }

  if (count) console.log(`  📷 ${count}/${images.length} images uploaded`);
  return result;
}

function buildVaultMarkdown({ id, url, title, summary, content, tags, channel, sourceType, obsidianPath, createdAt }) {
  return buildKnowledgeMarkdown({
    id,
    type: "knowledge-item",
    title,
    summary,
    content,
    tags: tags || [],
    source: url,
    saved: createdAt ? new Date(createdAt).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    channel: channel || "telegram",
    sourceType: sourceType || "webpage",
    canonicalPath: obsidianPath,
  });
}

// ── Phase D: Goal/Schedule Markdown materializers ──────────────────────────
// Reads canonical goal + schedule lists via the same in-process services that
// /api/notion-goals and /api/notion-schedule use, builds Markdown via
// lib/local/materializers, and writes idempotently into the vault.
//
// Idempotency: we only rewrite a file when the new content's body bytes
// differ from the on-disk bytes (frontmatter `updated:` aside). This keeps
// Obsidian Sync churn minimal even when the worker runs every 5 minutes.

async function readFileOrNull(absPath) {
  if (!existsSync(absPath)) return null;
  try { return await readFile(absPath, "utf-8"); } catch { return null; }
}

// 2026-05-16 (design doc 29) — `vaultOverride` lets Knowledge writes
// target a dedicated vault (KNOWLEDGE_VAULT) while goals/schedule keep
// the default VAULT. Path-escape guard adapts to whichever root applies.
async function writeNoteIdempotent({ canonical_path, content }, { vaultOverride } = {}) {
  const ctx = getVaultContext();
  const vaultRoot = vaultOverride || ctx.VAULT;
  const filePath = resolveLegacyVaultFile(vaultRoot, canonical_path);
  const existing = await readFileOrNull(filePath);
  if (!shouldRewriteNote(existing, content)) return { written: false, reason: "unchanged" };
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  return { written: true, path: filePath };
}

async function materializeGoals() {
  let createGoalService;
  try { ({ createGoalService } = await import("../app/api/lib/runtime/composition.js")); }
  catch (e) { console.warn("[sync-queue] goal materializer skipped:", e.message); return; }

  let goals = [];
  try {
    const svc = createGoalService();
    goals = await svc.list();
  } catch (e) {
    console.warn("[sync-queue] goal list failed:", e.message);
    return;
  }
  if (!Array.isArray(goals) || goals.length === 0) return;

  let written = 0;
  for (const goal of goals) {
    try {
      const note = buildGoalNote(goal);
      const result = await writeNoteIdempotent(note);
      if (result.written) written += 1;
    } catch (e) {
      console.warn(`[sync-queue] goal ${goal?.id} skipped:`, e.message);
    }
  }
  if (written > 0) console.log(`Goals materialized: ${written}/${goals.length}`);
}

async function materializeSchedule({ daysBack = 30, daysAhead = 60 } = {}) {
  let createScheduleService;
  try { ({ createScheduleService } = await import("../app/api/lib/runtime/composition.js")); }
  catch (e) { console.warn("[sync-queue] schedule materializer skipped:", e.message); return; }

  // Window: rolling daysBack...daysAhead around the vault timezone's today
  // so the worker doesn't try to materialize the entire calendar history
  // each tick.
  const from = shiftedDateISO(DEFAULT_TIMEZONE, -daysBack);
  const to = shiftedDateISO(DEFAULT_TIMEZONE, daysAhead);

  let events = [];
  try {
    const svc = createScheduleService();
    events = await svc.list({ from, to });
  } catch (e) {
    console.warn("[sync-queue] schedule list failed:", e.message);
    return;
  }
  if (!Array.isArray(events) || events.length === 0) return;

  let written = 0;
  for (const event of events) {
    try {
      const note = buildScheduleNote(event);
      const result = await writeNoteIdempotent(note);
      if (result.written) written += 1;
    } catch (e) {
      console.warn(`[sync-queue] event ${event?.id} skipped:`, e.message);
    }
  }
  if (written > 0) console.log(`Schedule events materialized: ${written}/${events.length}`);
}

// ── Phase D-extension: Knowledge drift sync (2026-05-14, design doc 23) ────
// Catches saved_urls rows that were never queue-materialized AND rows whose
// vault file drifted (deleted, hand-edited beyond canonical fields, or whose
// canonical content changed in cloud since last write). Window-based — older
// rows are stable and the one-shot scripts/knowledge-vault-backfill.mjs is
// the right tool for "audit the entire history" instead of every-5-min cron.
//
// Window default 90 days; override via env KNOWLEDGE_MATERIALIZE_DAYS_BACK.
async function materializeKnowledge() {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const { sb, VAULT, KNOWLEDGE_VAULT } = getContext();
  // 2026-05-16 (design doc 29) — choose target vault + mode based on env.
  // KNOWLEDGE_VAULT_PATH set → dedicated vault, strip `05-knowledge/` prefix.
  // Unset → legacy behaviour: shared osborn-vault, keep prefix.
  const targetVault = KNOWLEDGE_VAULT || VAULT;
  const vaultMode = KNOWLEDGE_VAULT ? "dedicated" : "shared";
  const daysBack = parseInt(process.env.KNOWLEDGE_MATERIALIZE_DAYS_BACK || "90", 10) || 90;
  const since = new Date();
  since.setDate(since.getDate() - daysBack);
  const sinceIso = since.toISOString();

  let rows = [];
  try {
    const { data, error } = await sb
      .from("saved_urls")
      .select("id, url, title, summary, content, tags, obsidian_path, channel, source_type, created_at, read_at, external_id, source_path, source_name, corpus_state, action_state, review_after")
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    rows = data || [];
  } catch (e) {
    console.warn("[sync-queue] knowledge list failed:", e.message);
    return;
  }
  if (rows.length === 0) return;

  const manifest = loadManifest(targetVault);
  let written = 0;
  let touched = 0;
  for (const row of rows) {
    try {
      const note = buildKnowledgeNote(row, { vault: vaultMode });
      const result = await writeNoteIdempotent(note, { vaultOverride: targetVault });
      if (result.written) {
        written += 1;
        upsertItem(manifest, row.id, { hash: contentHash(note.content), path: note.canonical_path });
      } else if (result.reason === "unchanged") {
        // Still bump last_seen so the manifest reflects the audit pass.
        upsertItem(manifest, row.id, {
          hash: manifest.items?.[row.id]?.hash || contentHash(note.content),
          path: note.canonical_path,
        });
      }
      touched += 1;
    } catch (e) {
      console.warn(`[sync-queue] knowledge ${row?.id} skipped:`, e.message);
    }
  }
  if (touched > 0) {
    manifest.stats.rows_in_cloud = Math.max(manifest.stats?.rows_in_cloud || 0, rows.length);
    saveManifest(targetVault, manifest);
  }
  if (written > 0) console.log(`Knowledge materialized: ${written}/${rows.length} (window ${daysBack}d, vault=${vaultMode}=${targetVault})`);
}

// ── Main ──
async function main() {
  loadScriptEnv();
  // Life sync remains available even when knowledge consumers are retired or
  // misconfigured. In particular, do not initialize Supabase for skipped work.
  await materializeGoals();
  await materializeSchedule();
  const state = legacyKnowledgeConsumerState();
  if (!state.active) {
    console.log(JSON.stringify({ knowledge: "skipped", code: state.code }));
    if (state.code === "LEGACY_KNOWLEDGE_CONFIGURATION_ERROR") process.exitCode = 1;
    return state;
  }
  await syncQueue();
  await extractPending();
  await fixBrokenImages();
  await materializeKnowledge();

  const { sb } = getContext();
  const { count: qC } = await sb.from("articles_queue").select("*", { count: "exact", head: true }).eq("status", "pending");
  const { count: pC } = await sb.from("saved_urls").select("*", { count: "exact", head: true }).eq("source_type", "wechat-pending");
  if (!qC && !pC) console.log("No pending articles.");
  return state;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error("[sync-queue] failed", error.code || "SYNC_FAILED");
    process.exitCode = 1;
  });
}

// Exported for tests so we can assert the cron tick wires the knowledge
// drift sync into the main loop alongside goals/schedule.
export {
  main,
  extractPending,
  fixBrokenImages,
  syncQueue,
  materializeGoals,
  materializeSchedule,
  materializeKnowledge,
};
