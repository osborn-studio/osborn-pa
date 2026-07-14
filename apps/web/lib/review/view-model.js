export function groupReviewItems(items = []) {
  const byPriority = (a, b) => (b.priority ?? 0) - (a.priority ?? 0);
  return {
    execution: items.filter((item) => item.lane === "execution").sort(byPriority),
    knowledge: items.filter((item) => item.lane === "knowledge").sort(byPriority),
  };
}

export function reviewBadge(grouped) {
  return grouped.execution.length + grouped.knowledge.length;
}
