// app/api/lib/knowledge/extract.js — URL content extraction
// Dynamic imports to avoid module load failures on Vercel edge

const FETCH_TIMEOUT = 9000;
const MAX_CONTENT_BYTES = 50 * 1024; // 50KB

// Browser-like headers to avoid anti-scraping blocks
const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

// ── Public helpers ──────────────────────────────────────────────────────────

export function isYouTubeUrl(url) {
  try {
    const u = new URL(url);
    return (
      u.hostname === "www.youtube.com" ||
      u.hostname === "youtube.com" ||
      u.hostname === "youtu.be" ||
      u.hostname === "m.youtube.com"
    );
  } catch {
    return false;
  }
}

export function isTwitterUrl(url) {
  try {
    const u = new URL(url);
    return (
      u.hostname === "twitter.com" ||
      u.hostname === "www.twitter.com" ||
      u.hostname === "mobile.twitter.com" ||
      u.hostname === "x.com" ||
      u.hostname === "www.x.com" ||
      u.hostname === "t.co" ||
      u.hostname === "fxtwitter.com" ||
      u.hostname === "vxtwitter.com" ||
      u.hostname === "fixupx.com"
    );
  } catch {
    return false;
  }
}

export function isWeChatArticle(url) {
  try {
    const u = new URL(url);
    return u.hostname === "mp.weixin.qq.com";
  } catch {
    return false;
  }
}

export function isInternalUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname;
    if (host === "localhost" || host === "[::1]") return true;
    // IPv4 private ranges
    const parts = host.split(".");
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
      const a = parseInt(parts[0], 10);
      const b = parseInt(parts[1], 10);
      if (a === 127) return true;                        // 127.x.x.x
      if (a === 10) return true;                         // 10.x.x.x
      if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16-31.x.x
      if (a === 192 && b === 168) return true;           // 192.168.x.x
      if (a === 169 && b === 254) return true;           // 169.254.x.x
      if (a === 0) return true;                          // 0.x.x.x
    }
    return false;
  } catch {
    return true; // Invalid URL → treat as internal
  }
}

/**
 * Extract content from a URL. Returns { title, content, source_type }
 * source_type: "webpage" | "wechat" | "youtube" | "twitter" | "bookmark"
 */
export async function extractContent(url) {
  // Twitter / X.com
  if (isTwitterUrl(url)) {
    const result = await extractTwitterContent(url);
    if (result) return { ...result, source_type: "twitter" };
    // Fallback to bookmark
    return { title: url, content: "", source_type: "bookmark" };
  }

  // YouTube
  if (isYouTubeUrl(url)) {
    const result = await extractYouTubeCaptions(url);
    if (result) return { ...result, source_type: "youtube" };
    // Fallback to bookmark
    return { title: url, content: "", source_type: "bookmark" };
  }

  // WeChat — Vercel (US IP) is always blocked by WeChat CAPTCHA.
  // Skip all extraction on Vercel. Mark as pending-extract for Mac mini cron.
  if (isWeChatArticle(url)) {
    // If running locally (Mac mini), try direct extraction
    if (process.env.OBSIDIAN_VAULT_PATH) {
      const result = await extractWithReadability(url);
      if (result) return { ...result, source_type: "wechat" };
    }
    // On Vercel: return placeholder, Mac mini will extract later
    return { title: url, content: "", source_type: "wechat-pending" };
  }

  // Regular webpage
  const result = await extractWithReadability(url);
  if (result) return { ...result, source_type: "webpage" };

  // Fallback to JINA
  const jinaResult = await extractWithJina(url);
  if (jinaResult) return { ...jinaResult, source_type: "webpage" };

  // Ultimate fallback: bookmark
  return { title: url, content: "", source_type: "bookmark" };
}

// ── Internal extractors ─────────────────────────────────────────────────────

async function extractWithReadability(url) {
  try {
    const isWeChat = isWeChatArticle(url);
    const headers = { ...BROWSER_HEADERS };
    if (isWeChat) headers["Referer"] = "https://mp.weixin.qq.com/";

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
    const res = await fetch(url, { signal: ctrl.signal, headers, redirect: "follow" });
    clearTimeout(timer);

    if (!res.ok) return null;
    const html = await res.text();
    if (!html || html.length < 100) return null;

    // WeChat-specific: check for CAPTCHA block
    if (isWeChat && html.includes("环境异常")) {
      console.log("[extract] WeChat CAPTCHA detected, trying proxy via Mac mini...");
      return await extractWeChatViaProxy(url);
    }

    const { JSDOM } = await import("jsdom");
    const { Readability } = await import("@mozilla/readability");
    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();

    if (!article || !article.textContent?.trim()) return null;

    return {
      title: article.title || url,
      content: truncate(article.textContent),
    };
  } catch {
    return null;
  }
}

/**
 * Proxy WeChat article extraction through Mac mini (bypasses Vercel IP block)
 */
async function extractWeChatViaProxy(url) {
  try {
    const proxyBase = process.env.OBSIDIAN_WRITE_URL || "http://localhost:3000";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
    const token = process.env.INTEGRATION_TOKEN || process.env.INBOX_TOKEN;

    const res = await fetch(`${proxyBase}/api/knowledge-extract`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ url }),
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json();
    if (data.title && data.content) {
      return { title: data.title, content: truncate(data.content) };
    }
    return null;
  } catch {
    return null;
  }
}

async function extractWithJina(url) {
  try {
    const jinaUrl = `https://r.jina.ai/${url}`;
    const headers = { Accept: "text/markdown" };
    const apiKey = process.env.JINA_API_KEY;
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
    const res = await fetch(jinaUrl, { signal: ctrl.signal, headers });
    clearTimeout(timer);

    if (!res.ok) return null;
    const text = await res.text();
    if (!text?.trim()) return null;

    // JINA returns markdown; first line is often the title
    const lines = text.trim().split("\n");
    const title = lines[0]?.replace(/^#\s*/, "") || url;
    const content = truncate(lines.slice(1).join("\n").trim());

    return { title, content };
  } catch {
    return null;
  }
}

async function extractYouTubeCaptions(url) {
  try {
    const { getSubtitles } = await import("youtube-captions-scraper");
    const videoId = extractYouTubeId(url);
    if (!videoId) return null;

    // Try Chinese first, then English, then auto
    for (const lang of ["zh-Hans", "zh", "en", "auto"]) {
      try {
        const captions = await getSubtitles({ videoID: videoId, lang });
        if (captions?.length) {
          const text = captions.map((c) => c.text).join(" ");
          return {
            title: `YouTube: ${videoId}`,
            content: truncate(text),
          };
        }
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1);
    return u.searchParams.get("v");
  } catch {
    return null;
  }
}

/**
 * Extract tweet content. Handles x.com, twitter.com, t.co.
 * Strategy: FxTwitter API → FixupX API → structured bookmark with URL metadata.
 */
async function extractTwitterContent(url) {
  try {
    let tweetUrl = url;

    // t.co short links → follow redirect to get real URL
    if (new URL(url).hostname === "t.co") {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
        const res = await fetch(url, {
          signal: ctrl.signal,
          headers: BROWSER_HEADERS,
          redirect: "follow",
        });
        clearTimeout(timer);
        tweetUrl = res.url;
        // If redirect went to a non-Twitter URL, it's not a tweet
        if (!isTwitterUrl(tweetUrl)) {
          return null;
        }
      } catch {
        return null;
      }
    }

    // Parse tweet ID from URL: x.com/{user}/status/{id}
    const parsed = new URL(tweetUrl);
    const pathMatch = parsed.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (!pathMatch) {
      // Not a tweet URL (profile page, etc.)
      return null;
    }

    const [, screenName, tweetId] = pathMatch;

    // Try multiple API providers
    const tweet = await fetchTweetFromAPIs(screenName, tweetId);

    if (tweet) {
      return formatTweet(tweet, screenName);
    }

    // All APIs failed → return minimal bookmark with URL info
    console.log(`[extract] Twitter APIs failed for ${screenName}/status/${tweetId}, using bookmark`);
    return {
      title: `X/@${screenName} (${tweetId})`,
      content: `推文链接: ${tweetUrl}\n作者: @${screenName}\n推文ID: ${tweetId}\n\n(推文内容提取失败，请在 X 客户端查看原文)`,
    };
  } catch (err) {
    console.error("[extract] Twitter extraction error:", err.message);
    return null;
  }
}

/**
 * Try fetching tweet data from multiple API providers.
 * Returns normalized tweet object or null.
 */
async function fetchTweetFromAPIs(screenName, tweetId) {
  // Provider list — try in order
  const providers = [
    `https://api.fxtwitter.com/${screenName}/status/${tweetId}`,
    `https://api.fixupx.com/${screenName}/status/${tweetId}`,
    `https://api.vxtwitter.com/${screenName}/status/${tweetId}`,
  ];

  for (const apiUrl of providers) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(apiUrl, {
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
      });
      clearTimeout(timer);

      if (!res.ok) continue;

      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("json")) continue;

      const data = await res.json();
      const tweet = data.tweet;
      if (tweet && (tweet.text || tweet.media)) {
        return tweet;
      }
    } catch {
      continue;
    }
  }

  return null;
}

/**
 * Format tweet object into { title, content }.
 */
function formatTweet(tweet, fallbackScreenName) {
  const parts = [];

  // Author info
  const author = tweet.author?.name || fallbackScreenName;
  const handle = tweet.author?.screen_name || fallbackScreenName;
  parts.push(`作者: ${author} (@${handle})`);
  if (tweet.created_at) parts.push(`发布时间: ${tweet.created_at}`);

  // Tweet text
  if (tweet.text) parts.push(`\n${tweet.text}`);

  // Media info — handle both nested and flat media structures
  const media = tweet.media || {};
  const videos = media.videos || media.video || [];
  const videoList = Array.isArray(videos) ? videos : (videos.url ? [videos] : []);
  for (const video of videoList) {
    const videoUrl = video.url || video.thumbnail_url || "(嵌入视频)";
    parts.push(`\n🎬 视频: ${videoUrl}`);
    if (video.duration || video.duration_ms) {
      const sec = video.duration || Math.round((video.duration_ms || 0) / 1000);
      if (sec) parts.push(`时长: ${sec}s`);
    }
  }

  const photos = media.photos || media.photo || [];
  const photoList = Array.isArray(photos) ? photos : (photos.url ? [photos] : []);
  for (const photo of photoList) {
    parts.push(`📷 图片: ${photo.url}`);
  }

  // Handle media.all array (some providers use this)
  if (media.all && Array.isArray(media.all)) {
    for (const item of media.all) {
      if (item.type === "video" && !videoList.length) {
        parts.push(`\n🎬 视频: ${item.url || item.thumbnail_url || "(嵌入视频)"}`);
      } else if (item.type === "photo" && !photoList.length) {
        parts.push(`📷 图片: ${item.url}`);
      }
    }
  }

  // Engagement stats
  if (tweet.likes || tweet.retweets || tweet.replies) {
    const stats = [];
    if (tweet.likes) stats.push(`❤️ ${tweet.likes}`);
    if (tweet.retweets) stats.push(`🔄 ${tweet.retweets}`);
    if (tweet.replies) stats.push(`💬 ${tweet.replies}`);
    parts.push(`\n${stats.join("  ")}`);
  }

  // Quote tweet
  if (tweet.quote?.text) {
    parts.push(`\n引用 @${tweet.quote.author?.screen_name || ""}:`);
    parts.push(tweet.quote.text);
  }

  const title = `${author}: ${(tweet.text || "").slice(0, 60)}${(tweet.text || "").length > 60 ? "…" : ""}`;

  return {
    title,
    content: truncate(parts.join("\n")),
  };
}

function truncate(text) {
  if (!text) return "";
  const bytes = Buffer.byteLength(text, "utf-8");
  if (bytes <= MAX_CONTENT_BYTES) return text;
  // Truncate by slicing characters (approximate)
  let result = text;
  while (Buffer.byteLength(result, "utf-8") > MAX_CONTENT_BYTES) {
    result = result.slice(0, Math.floor(result.length * 0.9));
  }
  return result + "\n\n[内容已截断]";
}
