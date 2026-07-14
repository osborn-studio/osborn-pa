import { NextResponse } from "next/server";
import { auth, unauthorized } from "../lib/notion.js";
import { resolveUserIdOrOwner } from "../lib/auth/resolve-user.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { listTimelineDay } from "../lib/services/timeline-journal.js";

export async function GET(request) {
  if (!auth(request)) return unauthorized();
  const date = new URL(request.url).searchParams.get("date");
  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
  try {
    return NextResponse.json(await listTimelineDay(date, {
      userId,
      repo: createActivityRepository(getSupabase()),
    }));
  } catch (error) {
    const status = error.message === "invalid_date" ? 400 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
}

export const dynamic = "force-dynamic";
