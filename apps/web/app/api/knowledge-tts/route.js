// app/api/knowledge-tts/route.js — TTS via MiniMax T2A v2
// POST /api/knowledge-tts { text, lang?, voice?, speed? }
// Returns audio/mpeg

const ALLOWED_VOICES = new Set([
  "female-tianmei-jingpin", "female-shaonv-jingpin", "female-yujie-jingpin", "female-chengshu-jingpin",
  "male-qn-jingying-jingpin", "male-qn-qingse-jingpin", "male-qn-daxuesheng-jingpin",
  "presenter_male", "presenter_female",
]);

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  return (request.headers.get("authorization") || "") === `Bearer ${token}`;
}

export async function POST(request) {
  if (!auth(request)) return new Response("Unauthorized", { status: 401 });

  let body;
  try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }

  const { text, lang, voice, speed } = body;
  if (!text || typeof text !== "string") {
    return new Response(JSON.stringify({ error: "text required" }), { status: 400 });
  }

  const chunk = text.slice(0, 3000);

  // Auto-detect: >15% CJK -> Chinese
  const cjk = (chunk.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const isChinese = lang === "zh" || (!lang && cjk / chunk.length > 0.15);

  const apiKey = process.env.MINIMAX_API_KEY;
  const groupId = process.env.MINIMAX_GROUP_ID;
  if (!apiKey || !groupId) {
    return new Response(JSON.stringify({ error: "MiniMax not configured" }), { status: 500 });
  }

  // Voice: use provided voice if allowed, otherwise default by language
  const voiceId = (voice && ALLOWED_VOICES.has(voice)) ? voice
    : isChinese ? "female-tianmei-jingpin" : "presenter_female";

  // Speed: clamp to 0.5-2.0
  const ttsSpeed = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));

  try {
    const res = await fetch(
      `https://api.minimax.chat/v1/t2a_v2?GroupId=${groupId}`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "speech-02-hd",
          text: chunk,
          voice_setting: {
            voice_id: voiceId,
            speed: ttsSpeed,
            vol: 1.0,
            pitch: 0,
          },
          audio_setting: {
            format: "mp3",
            sample_rate: 32000,
            bitrate: 128000,
          },
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      console.error("[knowledge-tts] MiniMax error:", res.status, errText);
      return new Response(JSON.stringify({ error: "TTS generation failed" }), { status: 502 });
    }

    const data = await res.json();

    if (data.base_resp?.status_code !== 0) {
      console.error("[knowledge-tts] MiniMax API error:", data.base_resp);
      return new Response(JSON.stringify({ error: data.base_resp?.status_msg || "TTS failed" }), { status: 502 });
    }

    const audioBuffer = Buffer.from(data.data.audio, "hex");

    return new Response(audioBuffer, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=3600" },
    });
  } catch (e) {
    console.error("[knowledge-tts] error:", e.message);
    return new Response(JSON.stringify({ error: "TTS generation failed" }), { status: 500 });
  }
}
