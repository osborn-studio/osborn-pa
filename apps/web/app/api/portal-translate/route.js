// app/api/portal-translate/route.js — Translate EN↔CN for agent files
// POST /api/portal-translate { text, from, to }
// Uses OpenAI (gpt-4o-mini) — OPENAI_API_KEY already on Vercel

import { NextResponse } from "next/server";
import { privilegedAuth } from "../lib/auth/integration-auth.js";

const GLOSSARY = {
  soul: "灵魂", identity: "身份", heartbeat: "心跳", memory: "记忆",
  bootstrap: "引导", agent: "智能体", workspace: "工作空间",
  "personal assistant": "个人助理", "code master": "编程大师",
  "business operator": "商业运营", "fund manager": "基金经理",
  "family teacher": "家庭教育", "relationship coach": "关系教练",
};

export async function POST(request) {
  if (!(await privilegedAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { text, from, to } = await request.json();

    if (!text || !from || !to || from === to) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    if (!text.trim()) {
      return NextResponse.json({ translated: "" });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "OPENAI_API_KEY not configured" }, { status: 500 });
    }

    const fromLabel = from === "en" ? "English" : "Chinese";
    const toLabel = to === "en" ? "English" : "Chinese";
    const glossaryStr = Object.entries(GLOSSARY)
      .map(([en, zh]) => `${en} = ${zh}`)
      .join("\n");

    const systemPrompt = [
      `You are a precise translator for OSBORN AI agent configuration files.`,
      `Translate from ${fromLabel} to ${toLabel}.`,
      `Preserve all Markdown formatting exactly.`,
      `Do NOT translate proper nouns: OSBORN, OpenClaw, Portal, Claude.`,
      `Do NOT translate YAML frontmatter (content between --- delimiters).`,
      `Do NOT add any explanation, just output the translation.`,
      `\nUse these fixed translations:\n${glossaryStr}`,
    ].join("\n");

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        max_tokens: 4096,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: text },
        ],
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      return NextResponse.json({ error: `OpenAI API error: ${err}` }, { status: 502 });
    }

    const data = await res.json();
    const translated = data.choices?.[0]?.message?.content || "";

    return NextResponse.json({ translated });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
