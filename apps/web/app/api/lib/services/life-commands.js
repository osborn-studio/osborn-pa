import { DEFAULT_TIMEZONE } from "../../../../lib/i18n/timezone.js";

function invalid(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function beijingToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DEFAULT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function repoFor(resource, deps) {
  const repo = {
    goal: deps.goalService,
    calendar: deps.scheduleService,
    task: deps.taskService,
  }[resource];
  if (!repo) throw invalid(`unsupported resource: ${resource}`);
  return repo;
}

async function queryResource(resource, query, deps) {
  const items = await repoFor(resource, deps).list(query || {});
  if (resource !== "goal" || !query?.column) return items;
  return items.filter((goal) => goal.column === query.column);
}

export async function executeLifeCommand(command, deps = {}) {
  const { action, resource, targetId, data = {}, query = {}, source } = command || {};

  if (action === "review") {
    if (!deps.reviewService) throw invalid("review service unavailable");
    if (resource === "review") {
      const result = data.periodStart || data.content
        ? await deps.reviewService.upsert(data)
        : await deps.reviewService.list(query);
      return { ok: true, action, resource, result };
    }
    const items = await queryResource(resource, query, deps);
    const result = await deps.reviewService.upsert({
      period: data.period || "day",
      periodStart: data.periodStart || beijingToday(deps.now?.()),
      content: { resource, items, ...(data.content || {}) },
      generatedSummary: data.generatedSummary,
    });
    return { ok: true, action, resource, result };
  }

  const repo = repoFor(resource, deps);
  let result;
  if (action === "create") result = await repo.create({ ...data, source });
  else if (action === "query") result = await queryResource(resource, query, deps);
  else if (action === "update") result = await repo.update(targetId, data);
  else if (action === "complete") {
    const patch = resource === "goal"
      ? { done: true, status: "done" }
      : resource === "calendar"
        ? { done: true }
        : { status: "done" };
    result = await repo.update(targetId, patch);
  } else {
    throw invalid(`unsupported action: ${action}`);
  }
  return { ok: true, action, resource, result };
}
