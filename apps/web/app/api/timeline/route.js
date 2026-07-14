import { NextResponse } from "next/server";
import { unauthorized } from "../lib/notion.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { listTimelineDay } from "../lib/services/timeline-journal.js";

export async function GET(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return unauthorized();
  const date = new URL(request.url).searchParams.get("date");
  try {
    return NextResponse.json(await listTimelineDay(date, {
      userId,
      repo: createActivityRepository(getServiceSupabase()),
    }));
  } catch (error) {
    const status = error.message === "invalid_date" ? 400 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
}

export const dynamic = "force-dynamic";
