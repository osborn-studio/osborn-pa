// app/api/knowledge-sync/route.js — Queue consumer: sync pending articles to Obsidian
// Called by Mac mini cron every 5 minutes (or manually)
// POST /api/knowledge-sync  (Authorization: Bearer INBOX_TOKEN)

import { NextResponse } from "next/server";
import { dequeue, markSynced } from "../lib/knowledge/supabase.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync } from "node:fs";

const VAULT_ROOT = process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME || "/root", "obsidian-vault");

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

  try {
    const items = await dequeue(10);
    if (!items.length) {
      return NextResponse.json({ ok: true, synced: 0, message: "No pending articles" });
    }

    let synced = 0;
    const errors = [];

    for (const item of items) {
      try {
        const filePath = resolve(VAULT_ROOT, item.folder, item.filename);

        // Ensure directory exists
        const dir = dirname(filePath);
        if (!existsSync(dir)) {
          await mkdir(dir, { recursive: true });
        }

        // Prevent path traversal
        if (!filePath.startsWith(VAULT_ROOT)) {
          errors.push({ id: item.id, error: "Path traversal detected" });
          continue;
        }

        await writeFile(filePath, item.content, "utf-8");
        await markSynced(item.id);
        synced++;
      } catch (err) {
        errors.push({ id: item.id, error: err.message });
      }
    }

    return NextResponse.json({
      ok: true,
      synced,
      total: items.length,
      errors: errors.length ? errors : undefined,
    });
  } catch (err) {
    console.error("[knowledge-sync]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
