// app/api/portal-history/route.js — Agent edit history (growth timeline)
// GET /api/portal-history?agentId=osborn&limit=50

import { NextResponse } from "next/server";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

export async function GET(request) {
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  try {
    const supabase = getSupabase();
    const { searchParams } = new URL(request.url);
    const agentId = searchParams.get("agentId");
    const limit = parseInt(searchParams.get("limit") || "50");

    if (!agentId) {
      return NextResponse.json({ error: "agentId required" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("agent_history")
      .select("id, agent_id, filename, edit_summary, created_at")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) throw error;

    // Calculate age
    const entries = data || [];
    let ageDays = 0;
    if (entries.length > 0) {
      const oldest = entries[entries.length - 1];
      ageDays = Math.floor((Date.now() - new Date(oldest.created_at).getTime()) / (1000 * 60 * 60 * 24));
    }

    return NextResponse.json({
      age: ageDays,
      totalEdits: entries.length,
      entries: entries.map((e) => ({
        id: e.id,
        filename: e.filename,
        summary: e.edit_summary || `Updated ${e.filename}`,
        date: e.created_at,
      })),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
