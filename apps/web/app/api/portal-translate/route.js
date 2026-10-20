// app/api/portal-translate/route.js — Translate EN↔CN for agent files
// POST /api/portal-translate { text, from, to }
// Model from the portal_translate task in /settings/llm (unified client).

import { NextResponse } from "next/server";
import { ownerAdmin } from "../lib/auth/integration-auth.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { complete } from "../lib/llm/client.js";

const GLOSSARY = {
  soul: "灵魂", identity: "身份", heartbeat: "心跳", memory: "记忆",
  bootstrap: "引导", agent: "智能体", workspace: "工作空间",
  "personal assistant": "个人助理", "code master": "编程大师",
  "business operator": "商业运营", "fund manager": "基金经理",
  "family teacher": "家庭教育", "relationship coach": "关系教练",
};

export async function POST(request) {
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  // Billed tenant (spend admission): the principal the gate accepted; ownerAdmin admits only admins.
  const { userId } = await resolveAuthorizedUser(request);
  try {
    const { text, from, to } = await request.json();

    if (!text || !from || !to || from === to) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    if (!text.trim()) {
      return NextResponse.json({ translated: "" });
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

    let translated;
    try {
      translated = (await complete({ task: "portal_translate", signal: request.signal, userId, messages: [{ role: "system", content: systemPrompt }, { role: "user", content: text }] })).text;
    } catch (error) {
      return NextResponse.json({ error: error.code || "LLM_FAILED" }, { status: error.spend ? error.status : error.code === "LLM_NOT_CONFIGURED" ? 503 : 502 });
    }

    return NextResponse.json({ translated });
  } catch (err) {
    return NextResponse.json({ error: "PORTAL_TRANSLATE_FAILED" }, { status: 500 });
  }
}
