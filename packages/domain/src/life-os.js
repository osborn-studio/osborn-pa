const ACTIVE_FOCUS_HORIZONS = new Set(["today", "tomorrow", "this_week"]);
const PROTECTED_STATUSES = new Set(["blocked", "deferred"]);
const TERMINAL_STATUSES = new Set(["done", "archived", "cancelled"]);

function dateParts(value, timezone) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const read = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { year: read("year"), month: read("month"), day: read("day") };
}

function parseDateOnly(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function dayNumber(parts) {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000);
}

function mondayNumber(parts) {
  const day = dayNumber(parts);
  const weekday = new Date(day * 86400000).getUTCDay() || 7;
  return day - weekday + 1;
}

function monthNumber(parts) {
  return parts.year * 12 + parts.month - 1;
}

function goalHorizon(goal) {
  return goal.column || goal.horizon || goal.column_name || "inbox";
}

function targetParts(goal, timezone) {
  const dateOnly = parseDateOnly(goal.targetDate || goal.target_date);
  if (dateOnly) return dateOnly;
  return dateParts(goal.dueAt || goal.due_at, timezone);
}

function projectedHorizon(target, today) {
  if (!target) return null;
  const delta = dayNumber(target) - dayNumber(today);
  if (delta <= 0) return "today";
  if (delta === 1) return "tomorrow";
  if (mondayNumber(target) === mondayNumber(today)) return "this_week";
  if (monthNumber(target) === monthNumber(today)) return "this_month";
  if (target.year === today.year) return "this_year";
  return null;
}

function isProtected(goal) {
  const status = goal.status || (goal.done ? "done" : "todo");
  const policy = goal.rolloverPolicy || goal.rollover_policy || "automatic";
  return Boolean(
    goal.done ||
    goal.archived ||
    goal.pinnedPriority ||
    goal.pinned_priority ||
    policy !== "automatic" ||
    PROTECTED_STATUSES.has(status) ||
    TERMINAL_STATUSES.has(status)
  );
}

/**
 * Resolve deterministic, Beijing-time-safe horizon movements without I/O.
 * The caller persists the returned patches with its own ownership scope.
 */
export function resolveGoalRollovers(goals, options = {}) {
  const timezone = options.timezone || "Asia/Shanghai";
  const now = options.now || new Date();
  const today = dateParts(now, timezone);
  if (!today) return [];

  return (goals || []).flatMap((goal) => {
    if (!goal?.id || isProtected(goal)) return [];
    const from = goalHorizon(goal);
    if (from === "inbox" || from === "today" || from === "lifetime") return [];

    const reference = dateParts(
      goal.horizonSetAt || goal.horizon_set_at || goal.updatedAt || goal.updated_at || goal.createdAt || goal.created_at,
      timezone,
    ) || today;
    const target = targetParts(goal, timezone);
    const targetProjection = projectedHorizon(target, today);
    let to = null;
    let reason = null;

    if (from === "tomorrow" && (dayNumber(today) > dayNumber(reference) || targetProjection === "today")) {
      to = "today";
      reason = "day_boundary";
    } else if (from === "next_week" && (
      mondayNumber(today) > mondayNumber(reference) ||
      ["today", "tomorrow", "this_week"].includes(targetProjection)
    )) {
      to = targetProjection && ["today", "tomorrow"].includes(targetProjection) ? targetProjection : "this_week";
      reason = "week_boundary";
    } else if (from === "next_month" && (
      monthNumber(today) > monthNumber(reference) ||
      ["today", "tomorrow", "this_week", "this_month"].includes(targetProjection)
    )) {
      to = targetProjection && targetProjection !== "this_month" ? targetProjection : "this_month";
      reason = "month_boundary";
    } else if (from === "this_week" && ["today", "tomorrow"].includes(targetProjection)) {
      to = targetProjection;
      reason = "target_date";
    } else if (from === "this_month" && ["today", "tomorrow", "this_week"].includes(targetProjection)) {
      to = targetProjection;
      reason = "target_date";
    } else if (from === "this_year" && targetProjection && targetProjection !== "this_year") {
      to = targetProjection;
      reason = "target_date";
    }

    return to && to !== from ? [{ id: goal.id, from, to, reason }] : [];
  });
}

function duePressure(goal, today, timezone) {
  const target = targetParts(goal, timezone);
  if (!target) return 0;
  const delta = dayNumber(target) - dayNumber(today);
  if (delta <= 0) return 90;
  if (delta === 1) return 60;
  if (delta <= 7) return 30;
  return 0;
}

/**
 * Select a reusable Morning Focus list for every client: 3 items unless `options.limit` (a positive integer) asks for
 * more. Every existing caller omits it and keeps the 3-item list.
 */
export function resolveMorningPriorities(goals, options = {}) {
  const timezone = options.timezone || "Asia/Shanghai";
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 3;
  const now = options.now || new Date();
  const today = dateParts(now, timezone);
  if (!today) return [];
  const horizonWeight = { today: 300, tomorrow: 200, this_week: 100 };

  return (goals || [])
    .filter((goal) => {
      const status = goal.status || (goal.done ? "done" : "todo");
      return goal?.id && ACTIVE_FOCUS_HORIZONS.has(goalHorizon(goal)) &&
        !goal.done && !goal.archived && !PROTECTED_STATUSES.has(status) && !TERMINAL_STATUSES.has(status);
    })
    .map((goal) => {
      const horizon = goalHorizon(goal);
      const numericPriority = Number(goal.priorityScore ?? goal.priority_score ?? 0);
      const score = (goal.pinnedPriority || goal.pinned_priority ? 10000 : 0) +
        horizonWeight[horizon] +
        (Number.isFinite(numericPriority) ? numericPriority * 10 : 0) +
        duePressure(goal, today, timezone);
      return { ...goal, horizon, resolvedScore: score };
    })
    .sort((a, b) => {
      if (b.resolvedScore !== a.resolvedScore) return b.resolvedScore - a.resolvedScore;
      const aTime = Date.parse(a.createdAt || a.created_at || 0) || 0;
      const bTime = Date.parse(b.createdAt || b.created_at || 0) || 0;
      if (aTime !== bTime) return aTime - bTime;
      return String(a.id).localeCompare(String(b.id));
    })
    .slice(0, limit)
    .map((goal, index) => ({
      ...goal,
      rank: index + 1,
      priorityReason: goal.priorityReason || goal.priority_reason || (goal.horizon === "today" ? "today" : "upcoming"),
    }));
}
