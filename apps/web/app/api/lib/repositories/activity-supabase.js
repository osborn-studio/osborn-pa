export function createActivityRepository(sb) {
  return {
    append: async (event) => {
      const { data, error } = await sb
        .from("activity_events")
        .insert(event)
        .select("*")
        .single();
      if (error) throw error;
      return data;
    },
    listRange: async ({ userId, from, to, limit = 200 }) => {
      const { data, error } = await sb
        .from("activity_events")
        .select("*")
        .eq("user_id", userId)
        .gte("occurred_at", from)
        .lt("occurred_at", to)
        .order("occurred_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return data || [];
    },
  };
}
