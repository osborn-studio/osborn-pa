#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
CHROME_DIR="${CHROME_DIR:-../../osborn-clipper}"
# Resolve relative to repo root. Users can override with CHROME_DIR env.
if [ ! -d "$CHROME_DIR" ]; then
  # Default to absolute path in the user's 01_active layout
  CHROME_DIR="/Users/osborn/Developer/ClaudeCode/01_active/osborn-clipper"
fi
if [ ! -f "$CHROME_DIR/lib/markdown.js" ]; then
  echo "❌ Chrome extension lib/markdown.js not found at $CHROME_DIR" >&2
  echo "   Set CHROME_DIR=/path/to/osborn-clipper and retry." >&2
  exit 1
fi

OUT_DIR="apps/web/public/clipper-safari"
OUT_BUNDLE="$OUT_DIR/content-bundle.js"
OUT_MANIFEST="$OUT_DIR/manifest.json"
VERSION=$(node -p "require('$CHROME_DIR/package.json').version")
BUILT_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
GIT_SHA=$(cd "$CHROME_DIR" && git rev-parse --short HEAD 2>/dev/null || echo "unknown")

mkdir -p "$OUT_DIR"

echo "→ Building Safari bundle (chrome source: $CHROME_DIR, v$VERSION / $GIT_SHA)"

{
  echo "// OSBORN Clipper Safari remote bundle v$VERSION"
  echo "// Built: $BUILT_AT from osborn-clipper@$GIT_SHA"
  echo "// Loaded by: osborn-clipper-safari/OSBORN\\ Clipper/Shared\\ (Extension)/Resources/content.js"
  echo ""
  echo "(function(OSBORN_CTX){"
  echo "  'use strict';"
  echo ""
  echo "  // ═══ Mozilla Readability (vendored) ═══"
  cat "$CHROME_DIR/lib/readability.js"
  echo ""
  echo "  // ═══ OSBORN Markdown (UMD) ═══"
  cat "$CHROME_DIR/lib/markdown.js"
  echo ""
  echo "  // OSBORN_MD is now on 'self' via the UMD wrapper"
  echo "  const { htmlToMarkdown } = self.OSBORN_MD;"
  echo ""
  echo "  // ═══ Extraction entry point (adapted from osborn-clipper/content.js) ═══"
  echo "  async function clip(ctx) {"
  echo "    try {"
  # Reuse the live image-scan + clone + Readability + gallery logic from content.js.
  # We want the logic body only — skip the IIFE, the message listener, and the
  # 'const { htmlToMarkdown } = window.OSBORN_MD;' line (we already have it above).
  # The easiest reliable slice: grep the block between the two anchor comments.
  # In content.js the relevant work is inside a try{} that starts after
  # 'chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {' and
  # ends before the 'sendResponse({ok:true,...})' call.
  # Rather than fragile extraction, we inline a clean re-implementation that
  # matches content.js behavior. Keep this in sync manually if content.js evolves.
  cat <<'CLIP_BODY'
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
        const placeholder = "__CODEBLOCK_" + codeBlocks.length + "__";
        codeBlocks.push(raw);
        const p = doc.createElement("p");
        p.textContent = placeholder;
        if (code.parentElement) code.parentElement.replaceChild(p, code);
      });

      const reader = new Readability(doc);
      const article = reader.parse();

      let title, content, excerpt = "", fallback = false;
      if (article && article.content) {
        let markdown = htmlToMarkdown(article.content);
        codeBlocks.forEach((raw, i) => {
          markdown = markdown.replace("__CODEBLOCK_" + i + "__", "\n```\n" + raw.trim() + "\n```\n");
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
          markdown = "\n## 图片内容\n\n" + missed.map((s) => "![](" + s + ")").join("\n\n") + "\n\n---\n\n" + markdown;
        }
        title = article.title || document.title;
        content = markdown;
        excerpt = article.excerpt || "";
      } else {
        const body = (document.body && document.body.innerText) ? document.body.innerText.trim() : "";
        const imgMd = allPageImages.size > 0
          ? "\n## 图片内容\n\n" + [...allPageImages].map((s) => "![](" + s + ")").join("\n\n") + "\n\n---\n\n"
          : "";
        title = document.title;
        content = imgMd + body.slice(0, 50000);
        fallback = true;
      }

      return {
        ok: true,
        title,
        content,
        excerpt,
        length: content.length,
        imageCount: allPageImages.size,
        missedImages: allPageImages.size, // simplified — total scanned
        fallback,
        bundleVersion: "__VERSION__",
        bundleSource: (OSBORN_CTX && OSBORN_CTX.source) || "remote",
      };
CLIP_BODY
  echo "    } catch (err) {"
  echo "      return { ok: false, error: err.message };"
  echo "    }"
  echo "  }"
  echo ""
  echo "  self.__OSBORN_CLIPPER__ = { clip, version: '$VERSION' };"
  echo "})(typeof OSBORN_CTX !== 'undefined' ? OSBORN_CTX : {});"
} > "$OUT_BUNDLE"

# Post-process: replace __VERSION__ marker
/usr/bin/sed -i '' "s/__VERSION__/$VERSION/g" "$OUT_BUNDLE"

# Compute SHA256 for manifest
SHA=$(shasum -a 256 "$OUT_BUNDLE" | awk '{print $1}')
BYTES=$(wc -c < "$OUT_BUNDLE" | tr -d ' ')

cat > "$OUT_MANIFEST" <<EOF
{
  "version": "$VERSION",
  "bundle_url": "/clipper-safari/content-bundle.js",
  "bundle_sha256": "$SHA",
  "bundle_bytes": $BYTES,
  "built_at": "$BUILT_AT",
  "source_sha": "$GIT_SHA",
  "min_shell_version": "1.1.0"
}
EOF

echo "✓ $OUT_BUNDLE ($BYTES bytes, sha256 ${SHA:0:12}…)"
echo "✓ $OUT_MANIFEST"
echo "→ Verifying local bundle artifacts"
node scripts/verify-safari-bundle.mjs >/tmp/osborn-safari-bundle-verify.json
cat /tmp/osborn-safari-bundle-verify.json
echo ""
echo "Next: cd $(pwd) && git add apps/web/public/clipper-safari/ && git commit && git push"
echo "After deploy: BASE_URL=https://osbornpa.com node scripts/verify-safari-bundle.mjs"
