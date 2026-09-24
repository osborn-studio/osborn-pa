import { NextResponse } from "next/server";
import { unauthorized } from "../lib/notion.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { computeProductMetrics, computeProductMetricsV2, readMetricPages } from "../lib/services/product-metrics.js";

export async function GET(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return unauthorized();
  const params = new URL(request.url).searchParams;
  const days = Math.min(Math.max(Number(params.get("days")) || 30, 1), 365);
  const from = new Date(Date.now() - days * 86_400_000).toISOString();
  const sb = getServiceSupabase();
  if(params.get('metricsVersion') === '2') {
    const asOf=Date.now(), until=new Date(asOf).toISOString();
    try {
      const [events,reviews]=await Promise.all([
        readMetricPages(()=>sb.from('activity_events').select('id,event_type,entity_id,occurred_at').eq('user_id',userId).gte('occurred_at',from).lte('occurred_at',until)),
        readMetricPages(()=>sb.from('review_items').select('id,created_at,resolved_at').eq('user_id',userId).gte('created_at',from).lte('created_at',until)),
      ]);
      // The legacy activity log has no immutable first-capture provenance.
      // Missing history stays excluded until canonical capture evidence exists.
      return NextResponse.json({days,...computeProductMetricsV2(events.rows,reviews.rows,{complete:events.complete&&reviews.complete,asOf})},{headers:{'Cache-Control':'private, no-store'}});
    } catch {return NextResponse.json({error:'metrics_unavailable'},{status:503});}
  }
  if(params.has('metricsVersion') && params.get('metricsVersion')!=='1') return NextResponse.json({error:'invalid_metrics_version'},{status:400});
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
