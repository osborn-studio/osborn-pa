export function computeKnowledgeFunnel(events) {
  const captured = events.filter((event) => event.event_type === "knowledge.captured");
  const captureTimes = new Map(captured.map((event) => [event.entity_id, Date.parse(event.occurred_at)]));
  const actionized7d = new Set(events.filter((event) => {
    if (event.event_type !== "knowledge.actionized") return false;
    const started = captureTimes.get(event.entity_id);
    const elapsed = Date.parse(event.occurred_at) - started;
    return started !== undefined && elapsed >= 0 && elapsed <= 7 * 86_400_000;
  }).map((event) => event.entity_id)).size;
  return {
    captured: captured.length,
    actionized_7d: actionized7d,
    rate: captured.length ? actionized7d / captured.length : 0,
  };
}

export function computeProductMetrics(events, reviews = []) {
  const module_events = {};
  const source_channels = {};
  for (const event of events) {
    module_events[event.event_type] = (module_events[event.event_type] || 0) + 1;
    if (event.source_channel) source_channels[event.source_channel] = (source_channels[event.source_channel] || 0) + 1;
  }
  const resolved = reviews.filter((review) => review.resolved_at).length;
  return {
    module_events,
    knowledge_funnel: computeKnowledgeFunnel(events),
    review_response: {
      created: reviews.length,
      resolved,
      rate: reviews.length ? resolved / reviews.length : 0,
    },
    source_channels,
  };
}
