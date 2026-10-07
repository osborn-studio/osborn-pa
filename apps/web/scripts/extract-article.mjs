#!/usr/bin/env node
// extract-article.mjs — Full article extraction with image download
// RETIRED: refuses with KNOWLEDGE_LEGACY_WRITER_RETIRED (see main()); kept for reference.
// Runs on Mac mini (local network, bypasses WeChat anti-scraping)
// Usage: node scripts/extract-article.mjs <url>
// Or: INBOX_TOKEN=xxx node scripts/extract-article.mjs <url>
//
// Does:
// 1. Fetch article HTML (with browser headers)
// 2. Extract content with Readability → Markdown
// 3. Download all images to ~/obsidian-vault/_attachments/<article-id>/
// 4. Replace image URLs with local paths in markdown
// 5. Save to Supabase saved_urls (content + summary)
// 6. Save to Obsidian vault

import { createClient } from "@supabase/supabase-js";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname, basename } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Load .env.local
const envPath = new URL("../.env.local", import.meta.url).pathname;
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

// Force IPv4 (WeChat IPv6 often fails)
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

const VAULT = process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME, "obsidian-vault");
const ATTACH_DIR = resolve(VAULT, "_attachments");
// Server-only script: prefer the service key so storage uploads and
// saved_urls updates work under RLS and with new-style (non-JWT) API keys.
const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY,
);

const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml",
  "Accept-Language": "zh-CN,zh;q=0.9",
  "Referer": "https://mp.weixin.qq.com/",
};

// ── Fetch + Extract (use curl — Node fetch has IPv6/TLS issues with WeChat) ──
async function fetchArticle(url) {
  // Use Playwright headless browser — renders JS, same as Chrome Clipper
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setExtraHTTPHeaders({
      "Accept-Language": "zh-CN,zh;q=0.9",
      "Referer": "https://mp.weixin.qq.com/",
    });
    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });

    // Wait for WeChat article content to render
    await page.waitForTimeout(2000);

    // Slow scroll to bottom — triggers ALL lazy-loaded images (supports 20+ images, long articles)
    // Scroll in small steps with pauses to let images load
    await page.evaluate(() => {
      return new Promise((resolve) => {
        let totalHeight = 0;
        const distance = 300; // smaller steps for more thorough loading
        const timer = setInterval(() => {
          window.scrollBy(0, distance);
          totalHeight += distance;
          if (totalHeight >= document.body.scrollHeight) {
            // Reached bottom — scroll back up slowly to catch any missed images
            clearInterval(timer);
            setTimeout(() => {
              window.scrollTo(0, 0);
              resolve();
            }, 1000);
          }
        }, 150); // slower scroll — 150ms between steps
        // Safety timeout for very long articles (万字长文)
        setTimeout(() => { clearInterval(timer); window.scrollTo(0, 0); resolve(); }, 20000);
      });
    });

    // Wait for images to finish loading after scroll
    await page.waitForTimeout(2000);

    // Fix ALL data-src → src (WeChat lazy-load pattern)
    const imgCount = await page.evaluate(() => {
      let fixed = 0;
      // Standard img[data-src]
      document.querySelectorAll("img[data-src]").forEach((img) => {
        const dataSrc = img.getAttribute("data-src");
        if (dataSrc && (!img.src || img.src.startsWith("data:") || img.src === "")) {
          img.src = dataSrc;
          fixed++;
        }
      });
      // WeChat carousel/slideshow images
      document.querySelectorAll("[data-src]").forEach((el) => {
        const src = el.getAttribute("data-src");
        if (src && src.includes("mmbiz") && el.tagName !== "IMG") {
          const img = document.createElement("img");
          img.src = src;
          el.appendChild(img);
          fixed++;
        }
      });
      // Background-image patterns
      document.querySelectorAll("[style*='background-image']").forEach((el) => {
        const m = el.style.backgroundImage.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/);
        if (m) {
          const img = document.createElement("img");
          img.src = m[1];
          el.appendChild(img);
          fixed++;
        }
      });
      return { total: document.querySelectorAll("img").length, fixed };
    });
    console.log(`    Images found: ${imgCount.total} (${imgCount.fixed} lazy-fixed)`);

    // Extract author and source metadata
    const meta = await page.evaluate(() => {
      const scripts = document.body.innerHTML;
      const authorMatch = scripts.match(/var author = "([^"]+)"/);
      const nickMatch = scripts.match(/var nickname = "([^"]+)"/);
      return {
        author: authorMatch?.[1]
          || document.querySelector('meta[name="author"]')?.content
          || document.querySelector('meta[property="og:article:author"]')?.content
          || null,
        sourceName: document.querySelector('#js_name')?.textContent?.trim()
          || document.querySelector('.profile_nickname')?.textContent?.trim()
          || nickMatch?.[1]
          || document.querySelector('meta[property="og:site_name"]')?.content
          || null,
      };
    });
    if (meta.author || meta.sourceName) {
      console.log(`    Author: ${meta.author || "?"} | Source: ${meta.sourceName || "?"}`);
    }

    const html = await page.content();
    await browser.close();

    if (html.includes("环境异常")) throw new Error("WeChat CAPTCHA block");
    if (html.length < 500) throw new Error("Empty response");

    console.log(`    Playwright rendered: ${html.length} bytes`);
    return { html, author: meta.author, sourceName: meta.sourceName };
  } catch (err) {
    await browser.close().catch(() => {});
    if (err.message.includes("CAPTCHA")) throw err;
    throw new Error(`Fetch failed: ${err.message}`);
  }
}

async function htmlToMarkdown(html) {
  const { JSDOM } = await import("jsdom");
  const { Readability } = await import("@mozilla/readability");

  // Step 1: Extract ALL code blocks from original HTML before Readability touches it
  const origDom = new JSDOM(html);
  const origDoc = origDom.window.document;
  const codeBlocks = [];

  // data-raw-code blocks (best quality — WeChat stores original formatted code here)
  origDoc.querySelectorAll("code[data-raw-code]").forEach((code) => {
    const raw = code.getAttribute("data-raw-code")
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    if (raw.length > 20) codeBlocks.push(raw);
  });

  // Also extract code from <code> blocks that use <br> for line breaks (no data-raw-code)
  origDoc.querySelectorAll("code").forEach((code) => {
    if (code.getAttribute("data-raw-code")) return; // already handled
    if (code.querySelector("br") || code.textContent.length > 60) {
      const text = innerTextWithBr(code);
      if (text.trim().length > 20) codeBlocks.push(text);
    }
  });

  console.log(`    Code blocks extracted from HTML: ${codeBlocks.length}`);

  // Step 2: Run Readability on a fresh copy
  const dom2 = new JSDOM(html);
  const doc2 = dom2.window.document;
  doc2.querySelectorAll("img[data-src]").forEach((img) => {
    if (!img.getAttribute("src") || img.src.startsWith("data:")) {
      img.setAttribute("src", img.getAttribute("data-src"));
    }
  });

  const reader = new Readability(doc2).parse();
  if (!reader) return null;

  // Step 3: Convert Readability output to markdown
  const contentDom = new JSDOM(reader.content);
  let md = domToMarkdown(contentDom.window.document.body);

  // Step 4: Fix broken code blocks in the markdown using extracted originals
  // Find all ``` blocks in md and replace single-line ones with matching originals
  let codeIdx = 0;
  md = md.replace(/```\n?([\s\S]*?)```/g, (match, block) => {
    const blockClean = block.replace(/\u00a0/g, ' ').replace(/\n/g, '').trim();
    // If block is single-line (broken) and we have a matching original
    if (block.split('\n').length <= 2 && blockClean.length > 30) {
      // Find the best matching code block
      let bestIdx = -1, bestScore = 0;
      for (let i = 0; i < codeBlocks.length; i++) {
        const origClean = codeBlocks[i].replace(/\n/g, '').replace(/ /g, '').trim();
        const blockFlat = blockClean.replace(/ /g, '');
        // Check overlap
        const minLen = Math.min(origClean.length, blockFlat.length, 40);
        let score = 0;
        for (let j = 0; j < minLen; j++) {
          if (origClean[j] === blockFlat[j]) score++;
        }
        if (score > bestScore && score > 8) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const fixed = codeBlocks[bestIdx];
        codeBlocks.splice(bestIdx, 1); // consume it
        return '```\n' + fixed.trim() + '\n```';
      }
    }
    return match;
  });

  // Step 5: Any remaining broken single-line code blocks — try smart line-break insertion
  md = md.replace(/```\n?([\s\S]*?)```/g, (match, block) => {
    if (block.split('\n').length > 3) return match; // already multi-line
    let code = block.replace(/\u00a0/g, ' ');
    if (code.length < 80) return match; // short, probably fine

    // Insert breaks before markdown headers, list items, tree chars, commands
    code = code.replace(/(#{1,4} )/g, '\n$1');
    code = code.replace(/(?<=[^\n])(- )/g, '\n$1');
    code = code.replace(/(?<=[^\n])(\d+\. )/g, '\n$1');
    code = code.replace(/([\u2502\u2514\u251c])/g, '\n$1');
    code = code.replace(/((?:openclaw|clawhub|cd |git |npm |curl ) )/g, '\n$1');
    code = code.replace(/(\{)/g, '\n$1');
    code = code.replace(/(\})/g, '\n$1');
    code = code.replace(/("[\w]+":)/g, '\n  $1');
    code = code.replace(/^\n+/, '');
    code = code.replace(/\n{3,}/g, '\n\n');

    return '```\n' + code + '\n```';
  });

  return {
    title: reader.title,
    markdown: md,
    excerpt: reader.excerpt,
  };
}

// Extract text from node, converting <br> to \n (for code blocks)
function innerTextWithBr(node) {
  let result = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) result += child.textContent;
    else if (child.nodeType === 1) {
      if (child.tagName === "BR") result += "\n";
      else result += innerTextWithBr(child);
    }
  }
  return result;
}

function domToMarkdown(node) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1) return "";

  const tag = node.tagName?.toLowerCase();
  const kids = () => Array.from(node.childNodes).map(domToMarkdown).join("");

  switch (tag) {
    case "h1": return `\n# ${kids().trim()}\n\n`;
    case "h2": return `\n## ${kids().trim()}\n\n`;
    case "h3": return `\n### ${kids().trim()}\n\n`;
    case "h4": return `\n#### ${kids().trim()}\n\n`;
    case "p": return `${kids().trim()}\n\n`;
    case "br": return "\n";
    case "strong": case "b": return `**${kids().trim()}**`;
    case "em": case "i": return `*${kids().trim()}*`;
    case "a": {
      const href = node.getAttribute("href") || "";
      const text = kids().trim();
      if (href && !href.startsWith("javascript:")) return `[${text}](${href})`;
      return text;
    }
    case "img": {
      const src = node.getAttribute("data-src") || node.getAttribute("src") || "";
      const alt = node.getAttribute("alt") || "";
      if (src && !src.startsWith("data:")) return `![${alt}](${src})\n\n`;
      return "";
    }
    case "ul": return "\n" + Array.from(node.children).map(li => `- ${domToMarkdown(li).trim()}`).join("\n") + "\n\n";
    case "ol": return "\n" + Array.from(node.children).map((li, i) => `${i + 1}. ${domToMarkdown(li).trim()}`).join("\n") + "\n\n";
    case "li": return kids();
    case "blockquote": return `\n> ${kids().trim().replace(/\n/g, "\n> ")}\n\n`;
    case "pre": {
      // Try data-raw-code first (WeChat stores original code here)
      const codeChild = node.querySelector("code[data-raw-code]");
      if (codeChild) {
        const raw = codeChild.getAttribute("data-raw-code")
          .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        return `\n\`\`\`\n${raw.trim()}\n\`\`\`\n\n`;
      }
      // Fallback: extract text with <br> → \n conversion
      const text = innerTextWithBr(node);
      return `\n\`\`\`\n${text.trim()}\n\`\`\`\n\n`;
    }
    case "code": {
      // Block code with data-raw-code
      const raw = node.getAttribute("data-raw-code");
      if (raw) {
        const decoded = raw.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        return `\n\`\`\`\n${decoded.trim()}\n\`\`\`\n\n`;
      }
      // Inline code
      if (!node.querySelector("br") && node.textContent.length < 200) {
        return `\`${node.textContent}\``;
      }
      // Block code without data-raw-code
      const text = innerTextWithBr(node);
      return `\n\`\`\`\n${text.trim()}\n\`\`\`\n\n`;
    }
    case "hr": return "\n---\n\n";
    case "figure": case "figcaption": return kids();
    case "script": case "style": case "noscript": return "";
    default: return kids();
  }
}

// ── Download images ──
async function downloadImages(markdown, articleId) {
  const imgDir = resolve(ATTACH_DIR, articleId);
  const imgRegex = /!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g;
  const images = [...markdown.matchAll(imgRegex)];

  if (!images.length) return markdown;

  if (!existsSync(imgDir)) await mkdir(imgDir, { recursive: true });

  let result = markdown;
  let downloaded = 0;

  const { execFileSync } = await import("node:child_process");

  for (const [full, alt, url] of images) {
    try {
      const hash = createHash("md5").update(url).digest("hex").slice(0, 8);
      // Detect extension from URL or default to jpg
      const urlExt = url.match(/wx_fmt=(\w+)/)?.[1] || url.match(/\.(\w{3,4})(?:\?|$)/)?.[1] || "jpg";
      const ext = { png: ".png", gif: ".gif", webp: ".webp", jpeg: ".jpg", jpg: ".jpg" }[urlExt] || ".jpg";
      const filename = `img-${hash}${ext}`;
      const filePath = resolve(imgDir, filename);

      // Download with curl (handles WeChat Referer check)
      execFileSync("curl", [
        "-sL", "--max-time", "10", "-o", filePath,
        "-H", "Referer: https://mp.weixin.qq.com/",
        "-H", `User-Agent: ${BROWSER_HEADERS["User-Agent"]}`,
        url,
      ], { maxBuffer: 5 * 1024 * 1024 });

      // Upload to Supabase Storage for web reader access
      const storagePath = `${articleId}/${filename}`;
      const imgData = readFileSync(filePath);
      const mimeType = ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : ext === ".webp" ? "image/webp" : "image/jpeg";
      try {
        await sb.storage.from("article-images").upload(storagePath, imgData, {
          contentType: mimeType,
        });
      } catch {}

      // Use Supabase public URL (works everywhere: web reader + Obsidian can fallback)
      const publicUrl = `${process.env.SUPABASE_URL}/storage/v1/object/public/article-images/${storagePath}`;
      result = result.replace(url, publicUrl);
      downloaded++;
    } catch (err) {
      console.log(`  ⚠ Image download failed: ${url.slice(0, 60)}... (${err.message})`);
    }
  }

  console.log(`  📷 Downloaded ${downloaded}/${images.length} images`);
  return result;
}

// ── LLM classify (call the API) ──
async function classify(url, title, content) {
  const token = process.env.INTEGRATION_TOKEN || process.env.INBOX_TOKEN;
  if (!token) throw new Error("INTEGRATION_TOKEN or INBOX_TOKEN required");
  const appUrl = "https://osbornpa.com";
  try {
    const res = await fetch(`${appUrl}/api/knowledge-save`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: "url", content: url, channel: "openclaw", extracted: { title, content } }),
    });
    return res.json();
  } catch {
    return null;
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
  const url = process.argv[2];
  if (!url) {
    console.log("Usage: node scripts/extract-article.mjs <url>");
    process.exit(1);
  }

  console.log(`🔗 Extracting: ${url}`);

  // 1. Fetch (returns { html, author, sourceName })
  const fetched = await fetchArticle(url);
  const html = fetched.html;
  console.log(`  ✓ Fetched ${html.length} bytes`);

  // 2. Extract
  const article = await htmlToMarkdown(html);
  if (!article) {
    console.error("  ✗ Extraction failed");
    process.exit(1);
  }
  console.log(`  ✓ Extracted: ${article.title}`);

  // 3. Download images
  const articleId = createHash("md5").update(url).digest("hex").slice(0, 12);
  const markdownWithImages = await downloadImages(article.markdown, articleId);

  // 4. Call knowledge-save API (handles classification + Supabase + queue)
  console.log(`  ⏳ Classifying...`);
  const result = await classify(url, article.title, markdownWithImages);

  if (result?.ok) {
    console.log(`  ✓ Saved: ${result.title}`);
    console.log(`    Folder: ${result.folder}`);
    console.log(`    Tags: ${(result.tags || []).join(", ")}`);
    console.log(`    Status: ${result.status}`);

    // 5. Update Supabase with content + author metadata
    if (result.status !== "duplicate") {
      await sb.from("saved_urls").update({
        content: markdownWithImages,
        author: fetched.author || null,
        source_name: fetched.sourceName || null,
      }).eq("url", url);
      console.log(`  ✓ Content updated | Author: ${fetched.author || "?"} | Source: ${fetched.sourceName || "?"}`);
    }
  } else {
    console.error(`  ✗ Save failed:`, result?.error || "unknown");
  }
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
