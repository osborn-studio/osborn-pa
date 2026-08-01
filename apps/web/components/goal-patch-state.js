export function applyGoalPatch(activeGoals, archivedGoals, id, fields) {
  const active = activeGoals || [];
  const archived = archivedGoals || [];
  const current = active.find(goal => goal.id === id)
    || archived.find(goal => goal.id === id);

  if (!current) return { active, archived };

  const updated = { ...current, ...fields };
  if (updated.archived) {
    return {
      active: active.filter(goal => goal.id !== id),
      archived: archived.some(goal => goal.id === id)
        ? archived.map(goal => goal.id === id ? updated : goal)
        : [updated, ...archived],
    };
  }

  return {
    active: active.some(goal => goal.id === id)
      ? active.map(goal => goal.id === id ? updated : goal)
      : [updated, ...active],
    archived: archived.filter(goal => goal.id !== id),
  };
}
