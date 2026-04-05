// app/api/knowledge-extract/route.js — Proxy endpoint for extracting article content
// Runs on Mac mini (local network) to bypass anti-scraping for WeChat etc.
// POST /api/knowledge-extract { url: "https://mp.weixin.qq.com/s/..." }
// Returns: { title, content }

import { NextResponse } from "next/server";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function POST(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { url } = body;
  if (!url) {
    return NextResponse.json({ error: "url required" }, { status: 400 });
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);

    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Referer": "https://mp.weixin.qq.com/",
      },
    });
    clearTimeout(timer);

    if (!res.ok) {
      return NextResponse.json({ error: `Fetch failed: ${res.status}` }, { status: 502 });
    }

    const html = await res.text();
    if (!html || html.length < 100) {
      return NextResponse.json({ error: "Empty response" }, { status: 502 });
    }

    // Check for CAPTCHA
    if (html.includes("环境异常")) {
      return NextResponse.json({ error: "WeChat CAPTCHA block" }, { status: 403 });
    }

    // Use Readability to extract
    const { JSDOM } = await import("jsdom");
    const { Readability } = await import("@mozilla/readability");
    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();

    if (article?.textContent?.trim()) {
      return NextResponse.json({
        title: article.title || url,
        content: article.textContent.trim(),
      });
    }

    return NextResponse.json({ error: "Extraction failed" }, { status: 422 });
  } catch (err) {
    console.error("[knowledge-extract]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
