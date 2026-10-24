// app/api/lib/agent-gateway/virtual-rollover.js
// The read side of the daily/weekly/monthly rollover (agent gateway spec r7). The page's listGoals persists a rollover
// (CAS update) while reading; a read-only credential must not. So the gateway computes the same movements with the pure
// resolveGoalRollovers and applies them to the in-memory view only: one pass, exactly what one listGoals call would persist.

/**
 * @param {Array<object>} goals wire-format goals (rowToWireFormat)
 * @returns {Array<{ goal: object, effective: string }>} the same goals, each with its effective horizon
 */
export function applyVirtualRollover(goals, deps, { now, timezone }) {
  const moves = new Map(deps.domain.resolveGoalRollovers(goals, { now, timezone }).map(move => [move.id, move.to]));
  return goals.map(goal => ({ goal, effective: moves.get(goal.id) ?? goal.column }));
}
