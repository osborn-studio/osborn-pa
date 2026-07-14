const ACTION_TARGETS = {
  add_to_corpus: "corpus",
  create_goal: "goal",
  create_calendar: "calendar",
  create_radar_signal: "radar_signal",
  archive: "archive",
};

async function createTarget(input, deps) {
  const type = ACTION_TARGETS[input.action];
  if (!type) throw new Error(`Unsupported knowledge action: ${input.action}`);
  if (input.action === "create_goal") {
    const goal = await deps.goalService.create({
      ...input.input,
      source: input.input?.source || "knowledge",
    });
    return { type, id: goal?.id ?? null };
  }
  if (input.action === "create_calendar") {
    const event = await deps.scheduleService.create({
      ...input.input,
      source: input.input?.source || "knowledge",
    });
    return { type, id: event?.id ?? null };
  }
  return { type, id: type === "corpus" ? input.knowledgeId : null };
}

export async function actionizeKnowledge(input, deps) {
  const existing = await deps.linkRepo.findByDecision(input);
  if (existing) return { idempotent: true, link: existing };

  const target = await createTarget(input, deps);
  const link = await deps.linkRepo.upsert({
    user_id: input.userId,
    knowledge_id: input.knowledgeId,
    target_type: target.type,
    target_id: target.id ?? null,
    decision_snapshot: { action: input.action, input: input.input ?? {} },
  });
  const lifecyclePatch = {
    action_state: "converted",
    actionized_at: new Date().toISOString(),
  };
  if (input.action === "add_to_corpus") lifecyclePatch.corpus_state = "ready";
  await deps.knowledgeRepo.updateLifecycle(
    input.knowledgeId,
    lifecyclePatch,
    { userId: input.userId },
  );
  await deps.reviewRepo.resolve({
    userId: input.userId,
    reviewId: input.reviewId,
    action: input.action,
  });
  await deps.activityRepo.append({
    user_id: input.userId,
    event_type: "knowledge.actionized",
    entity_type: "knowledge",
    entity_id: input.knowledgeId,
    metadata: {
      action: input.action,
      target_type: target.type,
      target_id: target.id ?? null,
    },
  });
  return { idempotent: false, link };
}
