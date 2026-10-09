// OSBORN Clipper — Bookmarklet bundle
// Loaded by: javascript:(()=>{var s=document.createElement('script');window.__OSBORN_TOKEN__='YOUR_TOKEN';s.src='https://osbornpa.com/clipper.js?'+Date.now();document.body.appendChild(s);})()
//
// Reads window.__OSBORN_TOKEN__, extracts the article, POSTs to /api/knowledge-save.

(function () {
  const API = "https://osbornpa.com/api/knowledge-save";
  const TOKEN = window.__OSBORN_TOKEN__ || "";

  // ── Floating status banner ──
  const banner = document.createElement("div");
  banner.id = "osborn-clipper-banner";
  banner.style.cssText =
    "position:fixed;top:12px;left:50%;transform:translateX(-50%);" +
    "z-index:2147483647;background:#111;color:#fff;padding:10px 16px;" +
    "border-radius:8px;font:14px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;" +
    "box-shadow:0 4px 12px rgba(0,0,0,0.3);max-width:90vw;text-align:center;";
  banner.textContent = "OSBORN Clipper 启动中…";
  // Remove any previous instance
  const old = document.getElementById("osborn-clipper-banner");
  if (old) old.remove();
  document.documentElement.appendChild(banner);
  const setStatus = (text, color) => {
    banner.textContent = text;
    if (color) banner.style.background = color;
  };
  const fadeOut = (delay) => setTimeout(() => banner.remove(), delay || 3000);

  if (!TOKEN) {
    setStatus("❌ 书签未带剪藏凭据，请在 /settings/clipper 重新生成", "#c0392b");
    fadeOut(5000);
    return;
  }

  // ── HTML → Markdown ──
  function textWithBr(node) {
    let r = "";
    for (const c of node.childNodes) {
      if (c.nodeType === 3) r += c.textContent;
      else if (c.nodeType === 1) {
        if (c.tagName === "BR") r += "\n";
        else r += textWithBr(c);
      }
    }
    return r;
  }

  function htmlTableToMarkdown(table) {
    const rows = Array.from(table.querySelectorAll("tr"));
    if (!rows.length) return "";
    const result = [];
    rows.forEach((row, i) => {
      const cells = Array.from(row.querySelectorAll("td, th")).map((c) => c.textContent.trim());
      result.push("| " + cells.join(" | ") + " |");
      if (i === 0) result.push("| " + cells.map(() => "---").join(" | ") + " |");
    });
    return "\n" + result.join("\n") + "\n\n";
  }

  function htmlToMarkdown(html) {
    const div = document.createElement("div");
    div.innerHTML = html;
    function walk(node) {
      if (node.nodeType === 3) return node.textContent;
      if (node.nodeType !== 1) return "";
      const tag = node.tagName.toLowerCase();
      const children = () => Array.from(node.childNodes).map(walk).join("");
      switch (tag) {
        case "h1": return `\n# ${children().trim()}\n\n`;
        case "h2": return `\n## ${children().trim()}\n\n`;
        case "h3": return `\n### ${children().trim()}\n\n`;
        case "h4": return `\n#### ${children().trim()}\n\n`;
        case "h5": case "h6": return `\n##### ${children().trim()}\n\n`;
        case "p": return `${children().trim()}\n\n`;
        case "br": return "\n";
        case "strong": case "b": return `**${children().trim()}**`;
        case "em": case "i": return `*${children().trim()}*`;
        case "a": {
          const href = node.getAttribute("href") || "";
          const text = children().trim();
          if (!text) return "";
          if (href && !href.startsWith("javascript:")) return `[${text}](${href})`;
          return text;
        }
        case "img": {
          const src = node.getAttribute("data-src") || node.getAttribute("src") || "";
          const alt = node.getAttribute("alt") || "";
          if (src && !src.startsWith("data:")) return `![${alt}](${src})\n\n`;
          return "";
        }
        case "ul": return "\n" + Array.from(node.children).map((li) => `- ${walk(li).trim()}`).join("\n") + "\n\n";
        case "ol": return "\n" + Array.from(node.children).map((li, i) => `${i + 1}. ${walk(li).trim()}`).join("\n") + "\n\n";
        case "li": return children();
        case "blockquote": return `\n> ${children().trim().replace(/\n/g, "\n> ")}\n\n`;
        case "pre": {
          const codeEl = node.querySelector("code[data-raw-code]");
          if (codeEl) {
            const raw = codeEl.getAttribute("data-raw-code")
              .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
            return `\n\`\`\`\n${raw.trim()}\n\`\`\`\n\n`;
          }
          return `\n\`\`\`\n${textWithBr(node).trim()}\n\`\`\`\n\n`;
        }
        case "code": {
          const raw = node.getAttribute("data-raw-code");
          if (raw) return `\n\`\`\`\n${raw.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim()}\n\`\`\`\n\n`;
          if (!node.querySelector("br") && node.textContent.length < 200) return `\`${node.textContent}\``;
          return `\n\`\`\`\n${textWithBr(node).trim()}\n\`\`\`\n\n`;
        }
        case "table": return htmlTableToMarkdown(node);
        case "hr": return "\n---\n\n";
        case "figure": return children();
        case "figcaption": return `*${children().trim()}*\n\n`;
        case "section": case "article": case "main": case "div": case "span":
          return children();
        case "script": case "style": case "noscript": return "";
        default: return children();
      }
    }
    return walk(div).replace(/\n{3,}/g, "\n\n").trim();
  }

  // ── Extract article ──
  function extract() {
    const allPageImages = new Set();
    document.querySelectorAll("img").forEach((img) => {
      const src = img.getAttribute("data-src") || img.getAttribute("src") || "";
      if (src && !src.startsWith("data:") && src.startsWith("http")) allPageImages.add(src);
    });
    document.querySelectorAll(
      "mp-slideshow img, .swiper-slide img, .slide_area img, [class*='carousel'] img, [class*='slider'] img, [class*='swiper'] img"
    ).forEach((img) => {
      const src = img.getAttribute("data-src") || img.getAttribute("src") || "";
      if (src && !src.startsWith("data:") && src.startsWith("http")) allPageImages.add(src);
    });
    document.querySelectorAll("[style*='background-image']").forEach((el) => {
      const m = (el.getAttribute("style") || "").match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/);
      if (m) allPageImages.add(m[1]);
    });
    document.querySelectorAll("[data-src]").forEach((el) => {
      const src = el.getAttribute("data-src") || "";
      if (src.startsWith("http") && (src.includes("mmbiz") || src.includes("wx_fmt"))) allPageImages.add(src);
    });

    const doc = document.cloneNode(true);
    doc.querySelectorAll("img[data-src]").forEach((img) => {
      if (!img.getAttribute("src") || img.getAttribute("src").startsWith("data:")) {
        img.setAttribute("src", img.getAttribute("data-src"));
      }
    });
    doc.querySelectorAll("[style*='background-image']").forEach((el) => {
      const m = (el.getAttribute("style") || "").match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/);
      if (m) {
        const img = doc.createElement("img");
        img.src = m[1];
        el.appendChild(img);
      }
    });
    doc.querySelectorAll("[data-src]:not(img)").forEach((el) => {
      const src = el.getAttribute("data-src") || "";
      if (src.startsWith("http") && (src.includes("mmbiz") || src.includes("wx_fmt"))) {
        const img = doc.createElement("img");
        img.src = src;
        el.appendChild(img);
      }
    });

    const codeBlocks = [];
    doc.querySelectorAll("code[data-raw-code]").forEach((code) => {
      const raw = code.getAttribute("data-raw-code")
        .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      const placeholder = `__CODEBLOCK_${codeBlocks.length}__`;
      codeBlocks.push(raw);
      const p = doc.createElement("p");
      p.textContent = placeholder;
      if (code.parentElement) code.parentElement.replaceChild(p, code);
    });

    const reader = new window.Readability(doc);
    const article = reader.parse();

    if (article && article.content) {
      let markdown = htmlToMarkdown(article.content);
      codeBlocks.forEach((raw, i) => {
        markdown = markdown.replace(`__CODEBLOCK_${i}__`, `\n\`\`\`\n${raw.trim()}\n\`\`\`\n`);
      });
      const markdownImages = new Set();
      const re = /!\[[^\]]*\]\(([^)]+)\)/g;
      let m;
      while ((m = re.exec(markdown)) !== null) markdownImages.add(m[1]);
      const missed = [...allPageImages].filter((src) => {
        if (src.includes("_icon") || src.includes("icon_") || src.includes("1x1")) return false;
        return !markdownImages.has(src);
      });
      if (missed.length > 0) {
        markdown = "\n## 图片内容\n\n" + missed.map((s) => `![](${s})`).join("\n\n") + "\n\n---\n\n" + markdown;
      }
      return { title: article.title || document.title, content: markdown };
    }
    // Fallback
    const body = (document.body && document.body.innerText) ? document.body.innerText.trim() : "";
    const imgMd = allPageImages.size > 0
      ? "\n## 图片内容\n\n" + [...allPageImages].map((s) => `![](${s})`).join("\n\n") + "\n\n---\n\n"
      : "";
    return { title: document.title, content: imgMd + body.slice(0, 50000), fallback: true };
  }

  // ── POST to osbornpa.com ──
  async function send(data) {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        type: "url",
        content: location.href,
        channel: "ios_bookmarklet",
        extracted: { title: data.title, content: data.content },
      }),
    });
    return res.json();
  }

  // ── Load Readability if missing, then run ──
  function run() {
    setStatus("📖 正在提取正文…");
    let data;
    try {
      data = extract();
    } catch (e) {
      setStatus("❌ 提取失败: " + e.message, "#c0392b");
      fadeOut(5000);
      return;
    }
    setStatus(`📤 已提取 ${data.content.length} 字, 上传中…`);
    send(data)
      .then((r) => {
        if (r && r.ok) {
          if (r.status === "duplicate") setStatus(`📎 已存在: ${r.title || data.title}`, "#7f8c8d");
          else setStatus(`✅ 已保存到 ${r.folder || "知识库"}`, "#27ae60");
        } else {
          setStatus(`❌ ${(r && r.error) || "保存失败"}`, "#c0392b");
        }
        fadeOut(4000);
      })
      .catch((e) => {
        setStatus(`❌ 网络错误: ${e.message}`, "#c0392b");
        fadeOut(5000);
      });
  }

  if (typeof window.Readability === "function") {
    run();
  } else {
    const s = document.createElement("script");
    s.src = "https://osbornpa.com/clipper-readability.js";
    s.onload = run;
    s.onerror = () => {
      setStatus("❌ 加载 Readability 失败", "#c0392b");
      fadeOut(5000);
    };
    document.documentElement.appendChild(s);
  }
})();
