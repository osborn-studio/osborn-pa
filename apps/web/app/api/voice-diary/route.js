// app/api/voice-diary/route.js — Write diary entries via voice command
// POST /api/voice-diary { text }
// Stores durably in Supabase and fails honestly when persistence is unavailable.

import { NextResponse } from "next/server";
import { ownerAdmin } from "../lib/auth/integration-auth.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { getOwnerTimezone } from "../lib/user-settings.js";
import { localDateISO } from "../../../lib/i18n/timezone.js";

export async function POST(request) {
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "text required" }, { status: 400 });
  }

  try {
    const now = new Date();
    const date = localDateISO(await getOwnerTimezone(), now); // YYYY-MM-DD
    const entry = {
      id: `voice-${Date.now()}`,
      timestamp: now.toISOString(),
      text,
      source: "voice",
      date,
    };

    // agent_history is RLS-locked to service-role access by migration 0019.
    const supabase = getServiceSupabase();
    const { error } = await supabase.from("agent_history").insert({
      agent_id: "osborn",
      filename: `diary-${date}.md`,
      content: text,
      edit_summary: `Voice diary: ${text.slice(0, 50)}`,
    });
    if (error) {
      const persistenceError = new Error("agent_history insert failed");
      persistenceError.code = error.code;
      throw persistenceError;
    }

    return NextResponse.json({ success: true, entry, storage: "supabase" });
  } catch (err) {
    console.error("voice-diary persistence failed", { code: err?.code || "unavailable" });
    return NextResponse.json({
      success: false,
      code: "DIARY_PERSISTENCE_FAILED",
      error: "Diary persistence unavailable",
    }, { status: 503 });
  }
}
