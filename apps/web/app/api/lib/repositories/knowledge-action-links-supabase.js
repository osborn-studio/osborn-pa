const ACTION_TARGETS = {
  add_to_corpus: "corpus",
  create_goal: "goal",
  create_calendar: "calendar",
  create_radar_signal: "radar_signal",
  archive: "archive",
};

export function createKnowledgeActionLinkRepository(sb) {
  return {
    findByDecision: async ({ userId, knowledgeId, action }) => {
      const targetType = ACTION_TARGETS[action];
      if (!targetType) return null;
      const { data, error } = await sb
        .from("knowledge_action_links")
        .select("*")
        .eq("user_id", userId)
        .eq("knowledge_id", knowledgeId)
        .eq("target_type", targetType)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    upsert: async (value) => {
      const { data: existing, error: findError } = await sb
        .from("knowledge_action_links")
        .select("*")
        .eq("user_id", value.user_id)
        .eq("knowledge_id", value.knowledge_id)
        .eq("target_type", value.target_type)
        .maybeSingle();
      if (findError) throw findError;
      if (existing) return existing;
      const { data, error } = await sb
        .from("knowledge_action_links")
        .insert(value)
        .select("*")
        .single();
      if (error) throw error;
      return data;
    },
  };
}
