// app/api/lib/services/reviews.js — Phase 2 Review 模块数据服务
// （blueprint v2 §6/§7）。表：reviews（migration 20260704090000）。
// Greenfield 模块：读写一律要求 userId（同 energy.js 的约定）。

import { getSupabase } from "../knowledge/supabase.js";

export const REVIEW_PERIODS = ["day", "week"];

function requireUserId(scope) {
  if (!scope?.userId) {
    const err = new Error("userId required");
    err.statusCode = 401;
    throw err;
  }
  return scope.userId;
}

export function rowToWireFormat(row) {
  return {
    id: row.id,
    period: row.period,
    periodStart: row.period_start,
    content: row.content || {},
    generatedSummary: row.generated_summary || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** GET — reviews of one period type, newest first; optional from/to. */
export async function listReviews({ period, from, to, limit = 30 } = {}, scope = {}) {
  const userId = requireUserId(scope);
  if (period && !REVIEW_PERIODS.includes(period)) {
    const err = new Error(`period must be one of: ${REVIEW_PERIODS.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabase();
  let q = sb.from("reviews").select("*").eq("user_id", userId);
  if (period) q = q.eq("period", period);
  if (from) q = q.gte("period_start", from);
  if (to) q = q.lte("period_start", to);
  q = q.order("period_start", { ascending: false }).limit(Math.min(Number(limit) || 30, 100));
  const { data, error } = await q;
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(rowToWireFormat);
}

/**
 * POST — upsert the review for (user_id, period, period_start).
 * Payload: { period, periodStart, content?, generatedSummary? }.
 * period_start 的换算（周起始日随 user_settings.week_start）由调用方完成。
 */
export async function upsertReview(payload, scope = {}) {
  const userId = requireUserId(scope);
  const { period, periodStart, content, generatedSummary } = payload || {};
  if (!REVIEW_PERIODS.includes(period)) {
    const err = new Error(`period must be one of: ${REVIEW_PERIODS.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  if (!periodStart || !/^\d{4}-\d{2}-\d{2}$/.test(periodStart)) {
    const err = new Error("periodStart (YYYY-MM-DD) is required");
    err.statusCode = 400;
    throw err;
  }
  if (content !== undefined && (content === null || typeof content !== "object" || Array.isArray(content))) {
    const err = new Error("content must be a JSON object");
    err.statusCode = 400;
    throw err;
  }
  const row = {
    user_id: userId,
    period,
    period_start: periodStart,
    updated_at: new Date().toISOString(),
  };
  if (content !== undefined) row.content = content;
  if (generatedSummary !== undefined) row.generated_summary = generatedSummary || null;

  const sb = getSupabase();
  const { data, error } = await sb
    .from("reviews")
    .upsert(row, { onConflict: "user_id,period,period_start" })
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}
