// app/api/portal-save/route.js — Save agent file + CN cache + history
// PUT /api/portal-save { agentId, filename, content, cnCache? }

import { NextResponse } from "next/server";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

export async function PUT(request) {
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  try {
    const supabase = getSupabase();
    const { agentId, filename, content, cnCache } = await request.json();

    if (!agentId || !filename || content === undefined) {
      return NextResponse.json({ error: "agentId, filename, content required" }, { status: 400 });
    }

    // Save to agent_files
    const update = {
      content,
      updated_at: new Date().toISOString(),
    };
    if (cnCache !== undefined) update.cn_cache = cnCache;

    const { error } = await supabase
      .from("agent_files")
      .update(update)
      .eq("agent_id", agentId)
      .eq("filename", filename);

    if (error) throw error;

    // Save to history
    await supabase.from("agent_history").insert({
      agent_id: agentId,
      filename,
      content,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
