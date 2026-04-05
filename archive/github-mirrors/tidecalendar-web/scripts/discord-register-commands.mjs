#!/usr/bin/env node
// Register Discord slash commands for OSBORN PA Knowledge Pipeline
// Usage: DISCORD_APP_ID=xxx DISCORD_BOT_TOKEN=xxx node scripts/discord-register-commands.mjs

const APP_ID = process.env.DISCORD_APP_ID;
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

if (!APP_ID || !BOT_TOKEN) {
  console.error("Set DISCORD_APP_ID and DISCORD_BOT_TOKEN env vars");
  process.exit(1);
}

const commands = [
  {
    name: "save",
    description: "保存链接到知识库 — Save a URL to your knowledge library",
    options: [
      {
        name: "url",
        description: "要保存的链接 URL",
        type: 3, // STRING
        required: true,
      },
    ],
  },
  {
    name: "clip",
    description: "保存文字笔记到知识库 — Clip text to your knowledge library",
    options: [
      {
        name: "text",
        description: "要保存的文字内容",
        type: 3, // STRING
        required: true,
      },
    ],
  },
  {
    name: "unread",
    description: "查看未读文章数量 — Check unread article count",
  },
];

async function register() {
  const res = await fetch(
    `https://discord.com/api/v10/applications/${APP_ID}/commands`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bot ${BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
    }
  );

  const data = await res.json();
  if (res.ok) {
    console.log(`✅ Registered ${data.length} commands:`);
    data.forEach((c) => console.log(`  /${c.name} — ${c.description}`));
  } else {
    console.error("❌ Failed:", data);
  }
}

register();
