// app/api/portal-agents/route.js — List agents and their files
// GET /api/portal-agents
// GET /api/portal-agents?id=osborn — single agent files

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
    const agentId = searchParams.get("id");

    if (agentId) {
      // Single agent — return all files
      const { data, error } = await supabase
        .from("agent_files")
        .select("*")
        .eq("agent_id", agentId)
        .order("filename");
      if (error) throw error;
      return NextResponse.json(data || []);
    }

    // List all agents (grouped)
    const { data, error } = await supabase
      .from("agent_files")
      .select("agent_id, filename, role, agent_name, agent_icon, agent_color, agent_desc, agent_model, updated_at")
      .order("agent_id");
    if (error) throw error;

    // Group by agent_id
    const agentMap = {};
    for (const row of data || []) {
      if (!agentMap[row.agent_id]) {
        agentMap[row.agent_id] = {
          id: row.agent_id,
          name: row.agent_name || row.agent_id,
          icon: row.agent_icon || "🤖",
          color: row.agent_color || "#6366f1",
          description: row.agent_desc || "",
          model: row.agent_model || "claude-sonnet-4-20250514",
          role: row.role || "sub",
          status: "active",
          files: [],
        };
      }
      agentMap[row.agent_id].files.push({
        name: row.filename,
        modified: row.updated_at,
      });
    }

    const agents = Object.values(agentMap);
    // Sort: core first, then alphabetical
    agents.sort((a, b) => {
      if (a.role === "core") return -1;
      if (b.role === "core") return 1;
      return a.name.localeCompare(b.name);
    });

    return NextResponse.json(agents);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
