import { NextResponse } from "next/server";
import { unauthorized } from "../lib/notion.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { createReviewRepository } from "../lib/repositories/review-supabase.js";
import { listDueReviewItems } from "../lib/services/review-queue.js";

export async function GET(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return unauthorized();
  const params = new URL(request.url).searchParams;
  const lane = params.get("lane") || undefined;
  const limit = Math.min(Number(params.get("limit")) || 50, 100);
  const repo = createReviewRepository(getServiceSupabase());
  const items = await listDueReviewItems({ userId, lane, limit }, { repo });
  return NextResponse.json({ items, user_id: userId });
}

export async function PATCH(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return unauthorized();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const repo = createReviewRepository(getServiceSupabase());
  if (body.action === "snooze" && body.id && body.until) {
    return NextResponse.json(await repo.snooze({ userId, reviewId: body.id, until: body.until }));
  }
  if (body.action === "dismiss" && body.id) {
    return NextResponse.json(await repo.dismiss({ userId, reviewId: body.id }));
  }
  return NextResponse.json({ error: "invalid_review_action" }, { status: 400 });
}

export const dynamic = "force-dynamic";
