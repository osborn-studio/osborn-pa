import { NextResponse } from "next/server";
import { auth, unauthorized } from "../lib/notion.js";
import { resolveUserIdOrOwner } from "../lib/auth/resolve-user.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { computeProductMetrics } from "../lib/services/product-metrics.js";

export async function GET(request) {
  if (!auth(request)) return unauthorized();
  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
  const params = new URL(request.url).searchParams;
  const days = Math.min(Math.max(Number(params.get("days")) || 30, 1), 365);
  const from = new Date(Date.now() - days * 86_400_000).toISOString();
  const sb = getSupabase();
  const [eventResult, reviewResult] = await Promise.all([
    sb.from("activity_events")
      .select("event_type, entity_id, source_channel, occurred_at")
      .eq("user_id", userId).gte("occurred_at", from).order("occurred_at", { ascending: true }),
    sb.from("review_items")
      .select("created_at, resolved_at")
      .eq("user_id", userId).gte("created_at", from),
  ]);
  if (eventResult.error) return NextResponse.json({ error: eventResult.error.message }, { status: 500 });
  if (reviewResult.error) return NextResponse.json({ error: reviewResult.error.message }, { status: 500 });
  return NextResponse.json({ days, ...computeProductMetrics(eventResult.data || [], reviewResult.data || []) });
}

export const dynamic = "force-dynamic";
