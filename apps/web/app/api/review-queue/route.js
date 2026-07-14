import { NextResponse } from "next/server";
import { auth, unauthorized } from "../lib/notion.js";
import { resolveUserIdOrOwner } from "../lib/auth/resolve-user.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { createReviewRepository } from "../lib/repositories/review-supabase.js";
import { listDueReviewItems } from "../lib/services/review-queue.js";

export async function GET(request) {
  if (!auth(request)) return unauthorized();
  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
  const params = new URL(request.url).searchParams;
  const lane = params.get("lane") || undefined;
  const limit = Math.min(Number(params.get("limit")) || 50, 100);
  const repo = createReviewRepository(getSupabase());
  const items = await listDueReviewItems({ userId, lane, limit }, { repo });
  return NextResponse.json({ items });
}

export async function PATCH(request) {
  if (!auth(request)) return unauthorized();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
  const repo = createReviewRepository(getSupabase());
  if (body.action === "snooze" && body.id && body.until) {
    return NextResponse.json(await repo.snooze({ userId, reviewId: body.id, until: body.until }));
  }
  if (body.action === "dismiss" && body.id) {
    return NextResponse.json(await repo.dismiss({ userId, reviewId: body.id }));
  }
  return NextResponse.json({ error: "invalid_review_action" }, { status: 400 });
}

export const dynamic = "force-dynamic";
