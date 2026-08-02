export async function syncLinkedCompletion(payload, deps = {}) {
  const { source, sourceId, done } = payload || {};
  if (!sourceId || !["goal", "event"].includes(source)) return { synced: 0 };
  if (!deps.linkRepo) throw new Error("link repository unavailable");

  if (source === "goal") {
    const links = await deps.linkRepo.listByGoal(sourceId);
    const ids = links.filter((link) => link.sync_completion !== false).map((link) => link.event_id).filter(Boolean);
    if (ids.length > 0) await deps.eventRepo.updateCompletion(ids, !!done);
    return { synced: ids.length, target: "event" };
  }

  const links = await deps.linkRepo.listByEvent(sourceId);
  const ids = links.filter((link) => link.sync_completion !== false).map((link) => link.goal_id).filter(Boolean);
  if (ids.length > 0) await deps.goalRepo.updateCompletion(ids, !!done);
  return { synced: ids.length, target: "goal" };
}

export async function syncLinkedCompletionInSupabase(payload, sb) {
  const { userId } = payload;
  if (!userId) throw new Error("userId required for completion sync");
  const linkRepo = {
    async listByGoal(goalId) {
      const { data, error } = await sb.from("goal_event_links")
        .select("event_id, sync_completion")
        .eq("goal_id", goalId)
        .eq("user_id", userId);
      if (error) throw new Error(`supabase link read: ${error.message}`);
      return data || [];
    },
    async listByEvent(eventId) {
      const { data, error } = await sb.from("goal_event_links")
        .select("goal_id, sync_completion")
        .eq("event_id", eventId)
        .eq("user_id", userId);
      if (error) throw new Error(`supabase link read: ${error.message}`);
      return data || [];
    },
  };
  return syncLinkedCompletion(payload, {
    linkRepo,
    eventRepo: {
      async updateCompletion(ids, done) {
        const { error } = await sb.from("calendar_events")
          .update({ done, status: done ? "done" : "scheduled" })
          .in("id", ids)
          .eq("user_id", userId);
        if (error) throw new Error(`supabase event sync: ${error.message}`);
      },
    },
    goalRepo: {
      async updateCompletion(ids, done) {
        const { error } = await sb.from("goals")
          .update({ done, status: done ? "done" : "todo", done_at: done ? new Date().toISOString() : null })
          .in("id", ids)
          .eq("user_id", userId);
        if (error) throw new Error(`supabase goal sync: ${error.message}`);
      },
    },
  });
}
