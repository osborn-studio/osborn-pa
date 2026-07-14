export async function enqueueKnowledgeReview(input, deps) {
  return deps.repo.upsertOpen({
    user_id: input.userId,
    lane: "knowledge",
    source_type: "saved_url",
    source_id: input.knowledgeId,
    status: "pending",
    priority: input.priority ?? 50,
    reason: input.reason,
    suggested_action: input.suggestedAction ?? {},
    due_at: input.dueAt ?? null,
  });
}

export async function listDueReviewItems(input, deps) {
  return deps.repo.listDue(input);
}

export async function resolveReviewItem(input, deps) {
  return deps.repo.resolve(input);
}
