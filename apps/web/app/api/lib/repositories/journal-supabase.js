function dataOrThrow(result) {
  if (result.error) throw result.error;
  return result.data;
}

export function createJournalRepository(sb) {
  return {
    getByDate: async ({ userId, date }) => dataOrThrow(await sb
      .from("journal_entries")
      .select("id, entry_date, narrative, source_event_ids, generated_at, edited_at")
      .eq("user_id", userId)
      .eq("entry_date", date)
      .maybeSingle()),
    upsert: async ({ userId, date, narrative, sourceEventIds, edited }) => dataOrThrow(await sb
      .from("journal_entries")
      .upsert({
        user_id: userId,
        entry_date: date,
        narrative,
        source_event_ids: sourceEventIds,
        generated_at: new Date().toISOString(),
        edited_at: edited ? new Date().toISOString() : null,
      }, { onConflict: "user_id,entry_date" })
      .select("id, entry_date, narrative, source_event_ids, generated_at, edited_at")
      .single()),
  };
}

export function createReviewSessionRepository(sb) {
  return {
    listDay: async ({ userId, from, to }) => dataOrThrow(await sb
      .from("review_sessions")
      .select("id, session_type, completed_at, decisions_count, summary")
      .eq("user_id", userId)
      .gte("started_at", from)
      .lt("started_at", to)
      .order("started_at", { ascending: true })) || [],
  };
}
