function normalizeEvent(event = {}) {
  return {
    date: event.date,
    timeStart: event.timeStart ?? event.time_start ?? null,
    timeEnd: event.timeEnd ?? event.time_end ?? null,
  };
}

function goalTitle(goal, fallbackTitle) {
  return goal?.title || goal?.text || goal?.name || fallbackTitle || "";
}

function buildLinkNotes({ goal_id, sync_completion }) {
  const metadata = {
    type: "goal_event_link",
    goal_id,
    sync_completion,
  };

  return [
    "```json",
    JSON.stringify(metadata, null, 2),
    "```",
  ].join("\n");
}

async function resolveGoal(payload, deps) {
  if (deps.goal) {
    return deps.goal;
  }

  if (deps.goalRepo?.get && payload.goal_id) {
    return deps.goalRepo.get(payload.goal_id);
  }

  return null;
}

export async function linkGoalToEvent(payload, deps = {}) {
  const operation = payload.operation || "link_goal_to_event";

  if (operation !== "link_goal_to_event") {
    return { error: "不支持的关联操作", statusCode: 400 };
  }

  if (!payload.goal_id) {
    return { error: "缺少目标 ID", statusCode: 400 };
  }

  const scheduleRepo = deps.scheduleRepo;
  if (!scheduleRepo?.create) {
    return { error: "缺少日程仓库", statusCode: 500 };
  }

  const goal = await resolveGoal(payload, deps);
  const title = goalTitle(goal, payload.goal_title).trim();
  if (!title) {
    return { error: "缺少目标标题", statusCode: 400 };
  }

  const eventInput = normalizeEvent(payload.event);
  if (!eventInput.date) {
    return { error: "缺少日程日期", statusCode: 400 };
  }

  const sync_completion = payload.sync_completion !== false;
  const event = await scheduleRepo.create({
    title,
    date: eventInput.date,
    timeStart: eventInput.timeStart,
    timeEnd: eventInput.timeEnd,
    category: "Work",
    done: false,
    notes: buildLinkNotes({
      goal_id: payload.goal_id,
      sync_completion,
    }),
  });

  const event_id = event?.id;

  return {
    ok: true,
    operation,
    goal_id: payload.goal_id,
    event_id,
    link_id: `${payload.goal_id}:${event_id}`,
    sync_completion,
    event,
  };
}

export async function syncGoalCompletionToLinkedEvent(payload, deps = {}) {
  const sync_completion = payload.sync_completion !== false;

  if (!sync_completion) {
    return {
      ok: true,
      skipped: true,
      event_id: payload.event_id,
      sync_completion,
    };
  }

  if (!payload.event_id) {
    return { error: "缺少日程 ID", statusCode: 400 };
  }

  const scheduleRepo = deps.scheduleRepo;
  if (!scheduleRepo?.update) {
    return { error: "缺少日程仓库", statusCode: 500 };
  }

  const event = await scheduleRepo.update(payload.event_id, { done: true });

  return {
    ok: true,
    event_id: payload.event_id,
    sync_completion,
    event,
  };
}

export async function removeLinkedEventsForGoal(payload, deps = {}) {
  if (!payload.goal_id) {
    return { error: "缺少目标 ID", statusCode: 400 };
  }

  const scheduleRepo = deps.scheduleRepo;
  if (!scheduleRepo?.listByGoalId || !scheduleRepo?.remove) {
    return { error: "缺少日程仓库", statusCode: 500 };
  }

  const events = await scheduleRepo.listByGoalId(payload.goal_id);
  const removed = [];

  for (const event of events) {
    if (!event?.id) continue;
    await scheduleRepo.remove(event.id);
    removed.push(event.id);
  }

  return {
    ok: true,
    goal_id: payload.goal_id,
    removed_event_ids: removed,
    removed_count: removed.length,
  };
}
