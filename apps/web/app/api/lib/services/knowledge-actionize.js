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
  if (input.action === "create_calendar") {
    const event = await deps.scheduleService.create({
      ...input.input,
      source: input.input?.source || "knowledge",
    });
    return { type, id: event?.id ?? null };
  }
  return { type, id: type === "corpus" ? input.knowledgeId : null };
}

// The fenced lifecycle RPC is idempotent and owner-scoped, so it runs first: an unknown or
// foreign row stops before any target or link exists, and a retry after an interrupted run
// (link written, conversion not) converges.
async function convert(input, deps) {
  const patch = { action_state: "converted" };
  if (input.action === "add_to_corpus") patch.corpus_state = "ready";
  try {
    await deps.knowledgeRepo.updateLifecycle(input.knowledgeId, patch, { userId: input.userId });
  } catch (error) {
    if (error?.message === "knowledge_not_found") error.statusCode = 404;
    throw error;
  }
}

export async function actionizeKnowledge(input, deps) {
  if (input.action === "create_goal") {
    throw Object.assign(new Error("GOAL_CONFIRMATION_REQUIRED"), { statusCode: 409 });
  }
  const existing = await deps.linkRepo.findByDecision(input);
  await convert(input, deps);
  if (existing) return { idempotent: true, link: existing };

  const target = await createTarget(input, deps);
  const link = await deps.linkRepo.upsert({
    user_id: input.userId,
    knowledge_id: input.knowledgeId,
    target_type: target.type,
    target_id: target.id ?? null,
    decision_snapshot: { action: input.action, input: input.input ?? {} },
  });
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
