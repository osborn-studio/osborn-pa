// app/api/knowledge-tts/route.js — TTS via Edge TTS (free, Microsoft neural voices)
// POST /api/knowledge-tts { text, lang? }
// Returns audio/mpeg. Inlined edge-tts logic to avoid TS-in-node_modules issue.

import { WebSocket } from "ws";

const BASE = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WS_URL = `wss://${BASE}/edge/v1?TrustedClientToken=${TOKEN}`;

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  return (request.headers.get("authorization") || "") === `Bearer ${token}`;
}

function escapeXml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function uuid() {
  return crypto.randomUUID().replaceAll("-", "");
}

function edgeTts(text, voice) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}&ConnectionId=${uuid()}`, {
      host: "speech.platform.bing.com",
      origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/103.0.5060.66 Safari/537.36 Edg/103.0.1264.44" },
    });

    const timeout = setTimeout(() => { ws.close(); reject(new Error("TTS timeout")); }, 30000);
    const chunks = [];

    ws.on("message", (rawData, isBinary) => {
      if (!isBinary) {
        if (rawData.toString("utf8").includes("turn.end")) {
          clearTimeout(timeout);
          resolve(Buffer.concat(chunks));
          ws.close();
        }
        return;
      }
      const data = rawData;
      const sep = "Path:audio\r\n";
      const idx = data.indexOf(sep);
      if (idx >= 0) chunks.push(data.subarray(idx + sep.length));
    });

    ws.on("error", (e) => { clearTimeout(timeout); reject(e); });

    const speechConfig = JSON.stringify({ context: { synthesis: { audio: {
      metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
      outputFormat: "audio-24khz-48kbitrate-mono-mp3",
    } } } });

    ws.on("open", () => {
      ws.send(
        `X-Timestamp:${Date()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${speechConfig}`,
        { compress: true },
        (err) => {
          if (err) { clearTimeout(timeout); return reject(err); }
          const ssml = `X-RequestId:${uuid()}\r\nContent-Type:application/ssml+xml\r\n`
            + `X-Timestamp:${Date()}Z\r\nPath:ssml\r\n\r\n`
            + `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>`
            + `<voice name='${voice}'><prosody rate='+5%' volume='+0%' pitch='+0Hz'>`
            + `${text}</prosody></voice></speak>`;
          ws.send(ssml, { compress: true }, (e2) => {
            if (e2) { clearTimeout(timeout); reject(e2); }
          });
        }
      );
    });
  });
}

export async function POST(request) {
  if (!auth(request)) return new Response("Unauthorized", { status: 401 });

  let body;
  try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }

  const { text, lang } = body;
  if (!text || typeof text !== "string") {
    return new Response(JSON.stringify({ error: "text required" }), { status: 400 });
  }

  const chunk = escapeXml(text.slice(0, 3000));

  // Auto-detect: >15% CJK → Chinese
  const cjk = (chunk.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const isChinese = lang === "zh" || (!lang && cjk / chunk.length > 0.15);
  const voice = isChinese ? "zh-CN-XiaoxiaoNeural" : "en-US-AriaNeural";

  try {
    const buf = await edgeTts(chunk, voice);
    return new Response(buf, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=3600" },
    });
  } catch (e) {
    console.error("[knowledge-tts] error:", e.message);
    return new Response(JSON.stringify({ error: "TTS generation failed" }), { status: 500 });
  }
}
