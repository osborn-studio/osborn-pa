import { getSupabase } from "../knowledge/supabase.js";
import { createScheduleItem } from "./canonical-schedule.js";

function requireUser(scope) {
  if (!scope?.userId) {
    const err = new Error("userId required");
    err.statusCode = 401;
    throw err;
  }
  return scope.userId;
}

export async function linkCanonicalGoalToEvent(payload, scope = {}) {
  const userId = requireUser(scope);
  const sb = getSupabase();
  const { data: goal, error: goalError } = await sb.from("goals")
    .select("id, title")
    .eq("id", payload.goal_id)
    .eq("user_id", userId)
    .single();
  if (goalError || !goal) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  const event = await createScheduleItem({
    title: goal.title,
    date: payload.event.date,
    timeStart: payload.event.time_start,
    timeEnd: payload.event.time_end,
    timezone: payload.event.timezone,
    category: "work",
    source: payload.source,
  }, { userId, scopeReads: true });

  const { data: link, error: linkError } = await sb.from("goal_event_links").insert({
    user_id: userId,
    goal_id: goal.id,
    event_id: event.id,
    link_type: "scheduled_for",
    sync_completion: payload.sync_completion !== false,
  }).select("id").single();
  if (linkError) {
    const { error: cleanupError } = await sb.from("calendar_events")
      .delete()
      .eq("id", event.id)
      .eq("user_id", userId);
    throw new Error(
      cleanupError ? "link creation and event cleanup failed" : "link creation failed",
      { cause: cleanupError || linkError },
    );
  }
  return {
    ok: true,
    operation: "link_goal_to_event",
    goal_id: goal.id,
    event_id: event.id,
    link_id: link.id,
    sync_completion: payload.sync_completion !== false,
    event,
  };
}

export async function removeCanonicalLinkedEvents(goalId, scope = {}) {
  const userId = requireUser(scope);
  const sb = getSupabase();
  const { data, error } = await sb.from("goal_event_links")
    .select("event_id")
    .eq("goal_id", goalId)
    .eq("user_id", userId);
  if (error) throw new Error(`supabase links: ${error.message}`);
  const eventIds = (data || []).map((link) => link.event_id).filter(Boolean);
  if (eventIds.length > 0) {
    const { error: deleteError } = await sb.from("calendar_events")
      .delete()
      .in("id", eventIds)
      .eq("user_id", userId);
    if (deleteError) throw new Error("linked event removal failed", { cause: deleteError });
  }
  return { ok: true, goal_id: goalId, removed_event_ids: eventIds, removed_count: eventIds.length };
}

/**
 * Read-only: which goal each of these events is scheduled for. Returns a Map event_id -> goal_id for the user's own
 * links (`scheduled_for`), at most one goal per event (the first link returned wins). Never writes.
 */
export async function listGoalIdsForEvents(eventIds, scope = {}) {
  const userId = requireUser(scope);
  const ids = [...new Set((eventIds || []).filter((id) => typeof id === "string" && id))];
  const result = new Map();
  if (ids.length === 0) return result;
  const sb = getSupabase();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await sb.from("goal_event_links")
      .select("event_id, goal_id")
      .in("event_id", ids.slice(i, i + 100))
      .eq("user_id", userId)
      .eq("link_type", "scheduled_for");
    if (error) throw new Error(`supabase links: ${error.message}`);
    for (const link of data || []) if (link.event_id && link.goal_id && !result.has(link.event_id)) result.set(link.event_id, link.goal_id);
  }
  return result;
}
