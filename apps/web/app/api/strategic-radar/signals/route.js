// app/api/strategic-radar/signals/route.js — Task 12 (plan §Task 12; design
// doc §6). Read-only projection of the production Strategic Radar snapshot
// onto the redesigned {id,title,status,confidence,evidence,relations,
// recommendedAction,updatedAt} signal shape.
//
// Session-only browser route (mirrors /api/strategic-radar/current). The
// shared inbox token ships in the public bundle (see auth.js rationale), so
// only the Supabase session may resolve the acting user. Never writes.

import { NextResponse } from "next/server";
import { sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import { getCurrentRadar } from "../../lib/strategic-radar/current.js";
import { mapCurrentToSignals } from "../../lib/strategic-radar/redesign-adapter.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";

export async function GET(request) {
  const userId = await sessionAuth(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspace_id") || "personal";
  try {
    const repo = createRepository(getSupabase());
    const current = await getCurrentRadar({ userId, workspaceId }, repo);
    const projected = mapCurrentToSignals(current);
    return NextResponse.json(projected);
  } catch (err) {
    return NextResponse.json(
      { error: "internal_error", message: err.message },
      { status: err.statusCode || 500 },
    );
  }
}
