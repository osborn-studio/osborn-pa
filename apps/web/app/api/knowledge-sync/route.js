// app/api/knowledge-sync/route.js — Queue consumer: sync pending articles to Obsidian
// Called by Mac mini cron every 5 minutes (or manually)
// POST /api/knowledge-sync  (Authorization: Bearer INTEGRATION_TOKEN, its registered
// service_principal:owner_integration successor, or an admin session — ownerAdmin; the public
// INBOX_TOKEN is refused). The consumer writes the OWNER's vault: `dequeue` takes only the owner's
// rows and logs a counter if a non-owner row ever appears (second-user design §3.3, P0-c).

import { resolveLegacyVaultFile } from "../../../lib/local/legacy-vault-path.js";
import { legacyKnowledgeConsumerState } from "../../../lib/local/legacy-knowledge-consumer-policy.js";
import { NextResponse } from "next/server";
import { dequeue, markSynced } from "../lib/knowledge/supabase.js";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync } from "node:fs";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

const VAULT_ROOT = process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME || "/root", "obsidian-vault");

async function auth(request) {
  return ownerAdmin(request);
}

export async function POST(request) {
  const gate = await auth(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const state = legacyKnowledgeConsumerState();
  if (!state.active) {
    return NextResponse.json({ ok: false, code: state.code }, {
      status: state.code === "LEGACY_KNOWLEDGE_RETIRED" ? 410 : 503,
    });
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
        const filePath = resolveLegacyVaultFile(VAULT_ROOT, item.folder, item.filename);

        // Validate before ALL filesystem side effects, including directory creation.
        const dir = dirname(filePath);
        if (!existsSync(dir)) {
          await mkdir(dir, { recursive: true });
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
