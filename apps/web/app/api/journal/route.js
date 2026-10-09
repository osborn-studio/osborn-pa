import { NextResponse } from "next/server";
import { unauthorized } from "../lib/notion.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { chatCompletion } from "../lib/knowledge/llm.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { createJournalRepository, createReviewSessionRepository } from "../lib/repositories/journal-supabase.js";
import { generateJournalEntry, shanghaiDayBounds } from "../lib/services/timeline-journal.js";

async function scope(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return { response: unauthorized() };
  return { userId };
}

export async function GET(request) {
  const resolved = await scope(request);
  if (resolved.response) return resolved.response;
  const date = new URL(request.url).searchParams.get("date");
  try { shanghaiDayBounds(date); } catch {
    return NextResponse.json({ error: "invalid_date" }, { status: 400 });
  }
  const entry = await createJournalRepository(getServiceSupabase()).getByDate({ userId: resolved.userId, date });
  return NextResponse.json({ entry });
}

export async function POST(request) {
  const resolved = await scope(request);
  if (resolved.response) return resolved.response;
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try { shanghaiDayBounds(body.date); } catch {
    return NextResponse.json({ error: "invalid_date" }, { status: 400 });
  }
  const sb = getServiceSupabase();
  try {
    const entry = await generateJournalEntry({
      date: body.date,
      userId: resolved.userId,
      narrative: body.narrative,
    }, {
      journalRepo: createJournalRepository(sb),
      activityRepo: createActivityRepository(sb),
      reviewSessionRepo: createReviewSessionRepository(sb),
      refine: body.refine === false ? null : (draft) => chatCompletion({
        task: "polish",
        signal: request.signal,
        userId: resolved.userId,
        messages: [
          { role: "system", content: "将事实日记润色成简洁、克制的第一人称中文日记。不得添加未提供的事件或判断，只返回正文。" },
          { role: "user", content: draft },
        ],
      }),
    });
    return NextResponse.json({ entry });
  } catch (error) {
    const status = error.message === "narrative_required" ? 400 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }
}

export const dynamic = "force-dynamic";
