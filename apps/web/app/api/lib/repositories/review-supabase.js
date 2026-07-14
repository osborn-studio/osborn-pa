function throwOnError(result) {
  if (result.error) throw result.error;
  return result.data;
}

export function createReviewRepository(sb) {
  return {
    upsertOpen: async (value) => {
      const existing = await sb
        .from("review_items")
        .select("*")
        .eq("user_id", value.user_id)
        .eq("lane", value.lane)
        .eq("source_type", value.source_type)
        .eq("source_id", value.source_id)
        .in("status", ["pending", "snoozed"])
        .maybeSingle();
      if (existing.error) throw existing.error;
      if (existing.data) return existing.data;

      const result = await sb.from("review_items").insert(value).select("*").single();
      return throwOnError(result);
    },
    listDue: async ({ userId, lane, now = new Date().toISOString(), limit = 100 }) => {
      let query = sb
        .from("review_items")
        .select("*")
        .eq("user_id", userId)
        .or(`and(status.eq.pending,or(due_at.is.null,due_at.lte.${now})),and(status.eq.snoozed,snoozed_until.lte.${now})`)
        .order("priority", { ascending: false })
        .order("created_at", { ascending: true })
        .limit(limit);
      if (lane) query = query.eq("lane", lane);
      const result = await query;
      return throwOnError(result) || [];
    },
    getById: async ({ userId, reviewId }) => {
      const result = await sb
        .from("review_items")
        .select("*")
        .eq("id", reviewId)
        .eq("user_id", userId)
        .maybeSingle();
      return throwOnError(result);
    },
    resolve: async ({ userId, reviewId, action }) => {
      const result = await sb
        .from("review_items")
        .update({
          status: "resolved",
          resolved_action: action,
          resolved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", reviewId)
        .eq("user_id", userId)
        .select("*")
        .single();
      return throwOnError(result);
    },
    snooze: async ({ userId, reviewId, until }) => {
      const result = await sb
        .from("review_items")
        .update({ status: "snoozed", snoozed_until: until, updated_at: new Date().toISOString() })
        .eq("id", reviewId)
        .eq("user_id", userId)
        .select("*")
        .single();
      return throwOnError(result);
    },
    dismiss: async ({ userId, reviewId }) => {
      const result = await sb
        .from("review_items")
        .update({ status: "dismissed", resolved_action: "dismiss", resolved_at: new Date().toISOString() })
        .eq("id", reviewId)
        .eq("user_id", userId)
        .select("*")
        .single();
      return throwOnError(result);
    },
    startSession: async ({ userId, sessionType }) => {
      const result = await sb
        .from("review_sessions")
        .insert({ user_id: userId, session_type: sessionType })
        .select("*")
        .single();
      return throwOnError(result);
    },
    completeSession: async ({ userId, sessionId, decisionsCount, summary = {} }) => {
      const result = await sb
        .from("review_sessions")
        .update({
          completed_at: new Date().toISOString(),
          decisions_count: decisionsCount,
          summary,
        })
        .eq("id", sessionId)
        .eq("user_id", userId)
        .select("*")
        .single();
      return throwOnError(result);
    },
  };
}
